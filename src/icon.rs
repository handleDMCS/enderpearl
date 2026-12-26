//! The picture of enderpearl: a dark green pearl with a light on it, in large pixels. build.rs
//! draws the program's icon with this file, main.rs the one in the tray.

/// Square RGBA pixels, row by row from the top.
pub fn draw(side: usize) -> Vec<u8> {
    const GRID: f32 = 16.0;
    const SHADES: [[u8; 3]; 6] =
        [[0x0c, 0x37, 0x30], [0x10, 0x4c, 0x42], [0x17, 0x6b, 0x5b], [0x25, 0x8d, 0x78], [0x4f, 0xba, 0x9f], [0xc4, 0xf3, 0xe2]];
    let shade = |x: f32, y: f32| -> Option<[u8; 3]> {
        // The middle of the large pixel that this point is in.
        let (x, y) = (x.floor() + 0.5 - GRID / 2.0, y.floor() + 0.5 - GRID / 2.0);
        let from_middle = x.hypot(y);
        if from_middle > 7.2 {
            return None;
        }
        if from_middle > 6.2 {
            return Some(SHADES[0]);
        }
        let from_light = (x + 2.0).hypot(y + 2.4);
        let glint = (x + 2.5).abs() < 1.1 && (y + 3.0).abs() < 1.1 && x + y < -4.0;
        Some(SHADES[if glint { 5 } else { [4, 4, 3, 3, 2, 2, 2, 1, 1, 1][(from_light as usize).min(9)] }])
    };
    let scale = GRID / side as f32;
    let point = |n: usize| (n as f32 + 0.5) * scale;
    let colors = (0..side * side).map(|i| shade(point(i % side), point(i / side)));
    colors.flat_map(|color| color.map_or([0; 4], |[r, g, b]| [r, g, b, 255])).collect()
}
