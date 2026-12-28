//! Gives the program its icon and version, as Explorer, the Start menu and Task Manager show them. A program
//! of Linux has neither: install.sh puts linux/enderpearl.svg where the desktop looks for icons.
#![cfg_attr(not(windows), allow(dead_code))]

#[path = "src/icon.rs"]
mod icon;

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    println!("cargo:rerun-if-changed=src/icon.rs");
    println!("cargo:rerun-if-changed=build.rs");
    let path = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("enderpearl.ico");
    std::fs::write(&path, ico(&[16, 32, 48, 128])).unwrap();
    winresource::WindowsResource::new()
        .set_icon(path.to_str().unwrap())
        .set("ProductName", "enderpearl")
        .set("FileDescription", "enderpearl")
        .compile()
        .unwrap();
}

/// An .ico file: a directory, then each picture as a 32-bit bitmap, upside down, with an empty mask.
fn ico(sides: &[usize]) -> Vec<u8> {
    let mut directory = vec![0, 0, 1, 0, sides.len() as u8, 0];
    let mut pictures = Vec::new();
    for &side in sides {
        let start = 6 + 16 * sides.len() + pictures.len();
        let header = [40u32, side as u32, side as u32 * 2, 1 | 32 << 16, 0, 0, 0, 0, 0, 0];
        pictures.extend(header.iter().flat_map(|n| n.to_le_bytes()));
        for row in icon::draw(side).chunks(side * 4).rev() {
            pictures.extend(row.chunks(4).flat_map(|p| [p[2], p[1], p[0], p[3]]));
        }
        pictures.extend(vec![0; side.div_ceil(32) * 4 * side]);
        let size = 6 + 16 * sides.len() + pictures.len() - start;
        directory.extend([side as u8, side as u8, 0, 0, 1, 0, 32, 0]);
        directory.extend((size as u32).to_le_bytes());
        directory.extend((start as u32).to_le_bytes());
    }
    directory.extend(pictures);
    directory
}
