//! The few float helpers `core` lacks without `std` (the device has no libm by default).

/// Rounds down; exact for the magnitudes layout uses (|x| < 2^31).
pub fn floor(x: f32) -> f32 {
    let i = x as i32 as f32;
    if i > x {
        i - 1.0
    } else {
        i
    }
}

pub fn ceil(x: f32) -> f32 {
    -floor(-x)
}

/// Rounds half up, like JavaScript's `Math.round` (the lab's reference).
pub fn round(x: f32) -> f32 {
    floor(x + 0.5)
}

/// `x` (design units) as an integer in 1/16 device pixels, rounded half up.
pub fn to_fx(x: f32, pixels_per_unit: f32) -> i32 {
    round(x * pixels_per_unit * 16.0) as i32
}

/// Linear interpolation, exact at both ends.
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    if t <= 0.0 {
        a
    } else if t >= 1.0 {
        b
    } else {
        a + (b - a) * t
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_like_javascript() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(1.05 * 96.0), 101.0);
        assert_eq!(floor(-0.5), -1.0);
        assert_eq!(ceil(0.2), 1.0);
        assert_eq!(to_fx(1.5, 2.0), 48);
    }
}
