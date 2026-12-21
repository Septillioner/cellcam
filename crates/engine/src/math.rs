use serde::{Deserialize, Serialize};

pub const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub const RAD_TO_DEG: f64 = 180.0 / std::f64::consts::PI;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Basis {
    #[serde(rename = "xAxis")]
    pub x_axis: Vec3,
    #[serde(rename = "yAxis")]
    pub y_axis: Vec3,
    #[serde(rename = "zAxis")]
    pub z_axis: Vec3,
}

impl Default for Basis {
    fn default() -> Self {
        Self {
            x_axis: Vec3::new(1.0, 0.0, 0.0),
            y_axis: Vec3::new(0.0, 1.0, 0.0),
            z_axis: Vec3::new(0.0, 0.0, 1.0),
        }
    }
}

pub fn vec_add(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(a.x + b.x, a.y + b.y, a.z + b.z)
}

pub fn vec_sub(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(a.x - b.x, a.y - b.y, a.z - b.z)
}

pub fn vec_scale(v: Vec3, s: f64) -> Vec3 {
    Vec3::new(v.x * s, v.y * s, v.z * s)
}

pub fn vec_dot(a: Vec3, b: Vec3) -> f64 {
    a.x * b.x + a.y * b.y + a.z * b.z
}

pub fn vec_cross(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(
        a.y * b.z - a.z * b.y,
        a.z * b.x - a.x * b.z,
        a.x * b.y - a.y * b.x,
    )
}

pub fn vec_len(v: Vec3) -> f64 {
    vec_dot(v, v).sqrt()
}

pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

pub fn normalize_or_fallback(v: Vec3, fallback: Vec3) -> Vec3 {
    let len = vec_len(v);
    if len > 1e-9 {
        vec_scale(v, 1.0 / len)
    } else {
        fallback
    }
}

pub fn mul_bases(a: Basis, b: Basis) -> Basis {
    let map = |axis: Vec3| {
        vec_add(
            vec_scale(a.x_axis, axis.x),
            vec_add(vec_scale(a.y_axis, axis.y), vec_scale(a.z_axis, axis.z)),
        )
    };
    Basis {
        x_axis: map(b.x_axis),
        y_axis: map(b.y_axis),
        z_axis: map(b.z_axis),
    }
}

pub fn transpose_basis(b: Basis) -> Basis {
    Basis {
        x_axis: Vec3::new(b.x_axis.x, b.y_axis.x, b.z_axis.x),
        y_axis: Vec3::new(b.x_axis.y, b.y_axis.y, b.z_axis.y),
        z_axis: Vec3::new(b.x_axis.z, b.y_axis.z, b.z_axis.z),
    }
}

pub fn angular_distance_deg(a: Basis, b: Basis) -> f64 {
    let trace = vec_dot(a.x_axis, b.x_axis) + vec_dot(a.y_axis, b.y_axis) + vec_dot(a.z_axis, b.z_axis);
    let cos_theta = ((trace - 1.0) * 0.5).clamp(-1.0, 1.0);
    cos_theta.acos() * RAD_TO_DEG
}
