use cellcam_engine::math::{
    mul_bases, transpose_basis, vec_add, vec_scale, vec_sub, Basis, Vec3, DEG_TO_RAD, RAD_TO_DEG,
};

pub fn normalize_angle_deg(deg: f64) -> f64 {
    let wrapped = (((deg + 180.0) % 360.0) + 360.0) % 360.0 - 180.0;
    if wrapped == -180.0 {
        180.0
    } else {
        wrapped
    }
}

pub fn compute_tool_basis(w_deg: f64, p_deg: f64, r_deg: f64) -> Basis {
    let rx = w_deg * DEG_TO_RAD;
    let ry = p_deg * DEG_TO_RAD;
    let rz = r_deg * DEG_TO_RAD;
    let (cx, sx) = (rx.cos(), rx.sin());
    let (cy, sy) = (ry.cos(), ry.sin());
    let (cz, sz) = (rz.cos(), rz.sin());
    Basis {
        x_axis: Vec3::new(cz * cy, sz * cy, -sy),
        y_axis: Vec3::new(cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx),
        z_axis: Vec3::new(cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx),
    }
}

pub fn basis_to_euler_deg(b: Basis, fallback_w: f64, fallback_r: f64) -> (f64, f64, f64) {
    let cos_p = (b.x_axis.x * b.x_axis.x + b.x_axis.y * b.x_axis.y).sqrt();
    let p = (-b.x_axis.z).atan2(cos_p) * RAD_TO_DEG;
    let (w, r) = if cos_p > 1e-6 {
        (
            b.y_axis.z.atan2(b.z_axis.z) * RAD_TO_DEG,
            b.x_axis.y.atan2(b.x_axis.x) * RAD_TO_DEG,
        )
    } else {
        (fallback_w, (-b.y_axis.x).atan2(b.y_axis.y) * RAD_TO_DEG)
    };
    let _ = fallback_r;
    (normalize_angle_deg(w), normalize_angle_deg(p), normalize_angle_deg(r))
}

pub fn transform_pose_with_offset(
    x: f64,
    y: f64,
    z: f64,
    w: f64,
    p: f64,
    r: f64,
    frame: &str,
    dx: f64,
    dy: f64,
    dz: f64,
    dw: f64,
    dp: f64,
    dr: f64,
    dir: f64,
) -> (f64, f64, f64, f64, f64, f64) {
    if frame == "user" {
        return (
            x + dir * dx,
            y + dir * dy,
            z + dir * dz,
            normalize_angle_deg(w + dir * dw),
            normalize_angle_deg(p + dir * dp),
            normalize_angle_deg(r + dir * dr),
        );
    }
    let r_cur = compute_tool_basis(w, p, r);
    let has_rot = dw != 0.0 || dp != 0.0 || dr != 0.0;
    let r_delta = if has_rot {
        Some(compute_tool_basis(dw, dp, dr))
    } else {
        None
    };
    let mut r_next = r_cur;
    let t_next;
    let origin = Vec3::new(0.0, 0.0, 0.0);
    if dir > 0.0 {
        if let Some(delta) = r_delta {
            r_next = mul_bases(r_cur, delta);
        }
        let add_shift = local_to_world(origin, r_cur, dx, dy, dz);
        t_next = vec_add(Vec3::new(x, y, z), add_shift);
    } else {
        if let Some(delta) = r_delta {
            r_next = mul_bases(r_cur, transpose_basis(delta));
        }
        let rem_shift = local_to_world(origin, r_next, dx, dy, dz);
        t_next = vec_sub(Vec3::new(x, y, z), rem_shift);
    }
    let (nw, np, nr) = if has_rot {
        basis_to_euler_deg(r_next, w, r)
    } else {
        (w, p, r)
    };
    (t_next.x, t_next.y, t_next.z, nw, np, nr)
}

fn local_to_world(origin: Vec3, basis: Basis, lx: f64, ly: f64, lz: f64) -> Vec3 {
    vec_add(
        origin,
        vec_add(
            vec_scale(basis.x_axis, lx),
            vec_add(vec_scale(basis.y_axis, ly), vec_scale(basis.z_axis, lz)),
        ),
    )
}
