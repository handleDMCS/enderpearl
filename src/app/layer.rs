//! The overlay as a layer of the desktop (wlr-layer-shell), and the blur behind it (ext-background-effect).
//! GTK knows neither. gtk-layer-shell adds the first to a window of GTK, and the second needs a few
//! messages to the desktop on GTK's own connection.

use std::ffi::{c_char, c_int, c_void};

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;
use wayland_client::backend::{Backend, ObjectId};
use wayland_client::globals::{GlobalListContents, registry_queue_init};
use wayland_client::protocol::{
    wl_compositor::WlCompositor, wl_region::WlRegion, wl_registry::WlRegistry, wl_surface::WlSurface,
};
use wayland_client::{Connection, Dispatch, EventQueue, Proxy, QueueHandle, delegate_noop};
use wayland_protocols::ext::background_effect::v1::client::ext_background_effect_manager_v1::ExtBackgroundEffectManagerV1;
use wayland_protocols::ext::background_effect::v1::client::ext_background_effect_surface_v1::ExtBackgroundEffectSurfaceV1;

/// A rectangle on the desktop: x, y, width, height.
pub type Area = [i32; 4];

type Window = *mut gtk::ffi::GtkWindow;

#[link(name = "gtk-layer-shell")]
unsafe extern "C" {
    fn gtk_layer_is_supported() -> c_int;
    fn gtk_layer_init_for_window(window: Window);
    fn gtk_layer_set_namespace(window: Window, name: *const c_char);
    fn gtk_layer_set_layer(window: Window, layer: c_int);
    fn gtk_layer_set_monitor(window: Window, monitor: *mut gtk::gdk::ffi::GdkMonitor);
    fn gtk_layer_set_anchor(window: Window, edge: c_int, on: c_int);
    fn gtk_layer_set_margin(window: Window, edge: c_int, margin: c_int);
    fn gtk_layer_set_keyboard_mode(window: Window, mode: c_int);
}

#[link(name = "gdk-3")]
unsafe extern "C" {
    fn gdk_wayland_display_get_wl_display(display: *mut gtk::gdk::ffi::GdkDisplay) -> *mut c_void;
    fn gdk_wayland_window_get_wl_surface(window: *mut gtk::gdk::ffi::GdkWindow) -> *mut c_void;
}

/// Left, right, top and bottom, as gtk-layer-shell counts them.
const EDGES: [c_int; 4] = [0, 1, 2, 3];
const OVERLAY: c_int = 3;
const NONE: c_int = 0;
const EXCLUSIVE: c_int = 1;

pub fn is_supported() -> bool {
    unsafe { gtk_layer_is_supported() != 0 }
}

/// Makes the window a layer above everything. Attached to all four edges, it fills the screen but for the
/// panel, and margins make it smaller. It must not be on screen yet.
pub fn init(window: &gtk::Window) {
    let window: Window = window.to_glib_none().0;
    unsafe {
        gtk_layer_init_for_window(window);
        gtk_layer_set_namespace(window, c"enderpearl".as_ptr());
        gtk_layer_set_layer(window, OVERLAY);
        EDGES.iter().for_each(|edge| gtk_layer_set_anchor(window, *edge, 1));
    }
}

/// Where it goes: on this screen, whose free part is `free`, over `stage`.
pub fn place(window: &gtk::Window, screen: Area, free: Area, stage: Area) {
    let display = WidgetExt::display(window);
    let monitors = (0..display.n_monitors()).filter_map(|n| display.monitor(n));
    let monitor = monitors.into_iter().find(|monitor| {
        let at = monitor.geometry();
        [at.x(), at.y()] == [screen[0], screen[1]]
    });
    let window: Window = window.to_glib_none().0;
    let ends = |[x, y, width, height]: Area| [x, -(x + width), y, -(y + height)];
    let (outer, inner) = (ends(free), ends(stage));
    unsafe {
        if let Some(monitor) = monitor {
            gtk_layer_set_monitor(window, monitor.to_glib_none().0);
        }
        for edge in EDGES {
            let at = edge as usize;
            gtk_layer_set_margin(window, edge, (inner[at] - outer[at]).max(0));
        }
    }
}

/// Without it, the desktop gives the keyboard to the window that had it before.
pub fn take_keyboard(window: &gtk::Window, on: bool) {
    unsafe { gtk_layer_set_keyboard_mode(window.to_glib_none().0, if on { EXCLUSIVE } else { NONE }) };
}

struct Nothing;

impl Dispatch<WlRegistry, GlobalListContents> for Nothing {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: <WlRegistry as Proxy>::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
delegate_noop!(Nothing: ignore WlCompositor);
delegate_noop!(Nothing: ignore WlRegion);
delegate_noop!(Nothing: ignore ExtBackgroundEffectManagerV1);
delegate_noop!(Nothing: ignore ExtBackgroundEffectSurfaceV1);

/// Blurs what is behind the overlay, on a desktop that can. Windows has no such thing for a program, so
/// there the page shows a picture of the screen.
pub struct Blur {
    with: Option<(Connection, EventQueue<Nothing>, WlCompositor, ExtBackgroundEffectManagerV1)>,
    now: Option<ExtBackgroundEffectSurfaceV1>,
}

impl Blur {
    pub fn new() -> Blur {
        let begin = || {
            let display = gtk::gdk::Display::default()?;
            let display = unsafe { gdk_wayland_display_get_wl_display(display.to_glib_none().0) };
            let connection = Connection::from_backend(unsafe { Backend::from_foreign_display(display.cast()) });
            let (globals, queue) = registry_queue_init::<Nothing>(&connection).ok()?;
            let compositor = globals.bind(&queue.handle(), 1..=6, ()).ok()?;
            let manager = globals.bind(&queue.handle(), 1..=1, ()).ok()?;
            Some((connection, queue, compositor, manager))
        };
        Blur { with: begin(), now: None }
    }

    /// The window must be on screen. It has a new surface each time, and the blur belongs to the surface.
    pub fn begin(&mut self, window: &gtk::Window) {
        const ALL: i32 = 1 << 15; // larger than any screen
        self.end();
        let (Some((connection, queue, compositor, manager)), Some(window)) = (&self.with, window.window()) else {
            return;
        };
        let queue = queue.handle();
        let surface = unsafe {
            let surface = gdk_wayland_window_get_wl_surface(window.to_glib_none().0);
            if surface.is_null() {
                return;
            }
            ObjectId::from_ptr(WlSurface::interface(), surface.cast())
        };
        let Some(surface) = surface.ok().and_then(|id| WlSurface::from_id(connection, id).ok()) else { return };
        let effect = manager.get_background_effect(&surface, &queue, ());
        let region = compositor.create_region(&queue, ());
        region.add(0, 0, ALL, ALL);
        effect.set_blur_region(Some(&region)); // it counts from GTK's next picture on
        region.destroy();
        let _ = connection.flush();
        self.now = Some(effect);
    }

    pub fn end(&mut self) {
        if let Some(effect) = self.now.take() {
            effect.destroy();
        }
    }
}
