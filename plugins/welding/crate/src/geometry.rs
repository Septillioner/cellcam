use cellcam_engine::math::{
    normalize_or_fallback, vec_add, vec_cross, vec_dot, vec_len, vec_scale, vec_sub, Basis, Vec3,
    RAD_TO_DEG,
};
use cellcam_fanuc::codec::TpProgram;
use cellcam_fanuc::wpr::{basis_to_euler_deg, compute_tool_basis};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_COLORS: [&str; 4] = ["#38bdf8", "#a78bfa", "#2ec27e", "#f472b6"];
pub const DEFAULT_PLANE_SCALE: f64 = 1.8;
pub const MIN_PLANE_SIZE_MM: f64 = 28.0;
pub const AUTO_CIRCLE_MAX_RADIUS_MM: f64 = 5000.0;
pub const AUTO_CIRCLE_MAX_REL_ERR: f64 = 0.35;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualWeldDatum {
    pub id: String,
    pub name: String,
    pub source: String,
    pub point_ids: Vec<u32>,
    pub center_mode: String,
    pub visible: bool,
    pub show_plane: bool,
    pub show_center: bool,
    pub show_circle: bool,
    pub plane_scale: f64,
    pub color: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointDatumDeviation {
    pub pos_id: u32,
    pub plane_dev_mm: f64,
    pub radial_dev_mm: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluatedWeldDatum {
    pub datum: VirtualWeldDatum,
    pub valid: bool,
    pub point_count: usize,
    pub fit_kind: String,
    pub center: Vec3,
    pub centroid: Vec3,
    pub normal: Vec3,
    pub u_axis: Vec3,
    pub v_axis: Vec3,
    pub tilt_deg: f64,
    pub radius_mm: Option<f64>,
    pub diameter_mm: Option<f64>,
    pub plane_size_mm: f64,
    pub plane_rms_mm: f64,
    pub plane_max_dev_mm: f64,
    pub radial_rms_mm: Option<f64>,
    pub radial_max_dev_mm: Option<f64>,
    pub deviations: Vec<PointDatumDeviation>,
}

#[derive(Clone, Copy)]
struct CartPoint {
    id: u32,
    xyz: Vec3,
    w: f64,
    p: f64,
    r: f64,
}

fn cartesian_point(program: &TpProgram, id: u32) -> Option<CartPoint> {
    let pos = program.positions.get(&id.to_string())?;
    if pos.get("kind").and_then(Value::as_str) != Some("cartesian") {
        return None;
    }
    Some(CartPoint {
        id,
        xyz: Vec3::new(
            pos.get("x").and_then(Value::as_f64).unwrap_or(0.0),
            pos.get("y").and_then(Value::as_f64).unwrap_or(0.0),
            pos.get("z").and_then(Value::as_f64).unwrap_or(0.0),
        ),
        w: pos.get("w").and_then(Value::as_f64).unwrap_or(0.0),
        p: pos.get("p").and_then(Value::as_f64).unwrap_or(0.0),
        r: pos.get("r").and_then(Value::as_f64).unwrap_or(0.0),
    })
}

fn jacobi_eigen_3x3(
    cxx: f64,
    cyy: f64,
    czz: f64,
    cxy: f64,
    cxz: f64,
    cyz: f64,
) -> [(f64, Vec3); 3] {
    let mut a = [[cxx, cxy, cxz], [cxy, cyy, cyz], [cxz, cyz, czz]];
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..30 {
        let mut p = 0;
        let mut q = 1;
        let mut max_val = a[0][1].abs();
        if a[0][2].abs() > max_val {
            max_val = a[0][2].abs();
            p = 0;
            q = 2;
        }
        if a[1][2].abs() > max_val {
            max_val = a[1][2].abs();
            p = 1;
            q = 2;
        }
        if max_val < 1e-12 {
            break;
        }
        let theta = 0.5 * (2.0 * a[p][q]).atan2(a[q][q] - a[p][p]);
        let c = theta.cos();
        let s = theta.sin();
        for k in 0..3 {
            if k == p || k == q {
                continue;
            }
            let akp = a[k][p];
            let akq = a[k][q];
            a[k][p] = c * akp - s * akq;
            a[p][k] = a[k][p];
            a[k][q] = s * akp + c * akq;
            a[q][k] = a[k][q];
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        a[p][p] = c * c * app - 2.0 * s * c * apq + s * s * aqq;
        a[q][q] = s * s * app + 2.0 * s * c * apq + c * c * aqq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;
        for k in 0..3 {
            let vkp = v[k][p];
            let vkq = v[k][q];
            v[k][p] = c * vkp - s * vkq;
            v[k][q] = s * vkp + c * vkq;
        }
    }
    let mut pairs = [
        (a[0][0], Vec3::new(v[0][0], v[1][0], v[2][0])),
        (a[1][1], Vec3::new(v[0][1], v[1][1], v[2][1])),
        (a[2][2], Vec3::new(v[0][2], v[1][2], v[2][2])),
    ];
    pairs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    pairs
}

fn build_tangent_basis(normal: Vec3, hint_axis: Option<Vec3>) -> (Vec3, Vec3) {
    let candidate = hint_axis.unwrap_or(if normal.z.abs() < 0.9 {
        Vec3::new(0.0, 0.0, 1.0)
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    });
    let proj = vec_sub(candidate, vec_scale(normal, vec_dot(candidate, normal)));
    let u_axis = normalize_or_fallback(
        proj,
        normalize_or_fallback(vec_cross(Vec3::new(0.0, 1.0, 0.0), normal), Vec3::new(1.0, 0.0, 0.0)),
    );
    let v_axis = normalize_or_fallback(vec_cross(normal, u_axis), Vec3::new(0.0, 1.0, 0.0));
    (u_axis, v_axis)
}

fn average_tool_z(points: &[CartPoint]) -> Vec3 {
    let mut sum = Vec3::default();
    for pt in points {
        sum = vec_add(sum, compute_tool_basis(pt.w, pt.p, pt.r).z_axis);
    }
    normalize_or_fallback(sum, Vec3::new(0.0, 0.0, 1.0))
}

fn fit_circle_2d(uvs: &[(f64, f64)]) -> Option<(f64, f64, f64)> {
    if uvs.len() < 3 {
        return None;
    }
    let mut suu = 0.0;
    let mut svv = 0.0;
    let mut suv = 0.0;
    let mut bu = 0.0;
    let mut bv = 0.0;
    for (u, v) in uvs {
        let r2 = u * u + v * v;
        suu += u * u;
        svv += v * v;
        suv += u * v;
        bu += u * r2;
        bv += v * r2;
    }
    let det = suu * svv - suv * suv;
    if det.abs() < 1e-6 {
        return None;
    }
    let uc = (svv * bu - suv * bv) / (2.0 * det);
    let vc = (-suv * bu + suu * bv) / (2.0 * det);
    let radius = uvs
        .iter()
        .map(|(u, v)| (u - uc).hypot(v - vc))
        .sum::<f64>()
        / uvs.len() as f64;
    if !radius.is_finite() || radius <= 0.5 || radius > AUTO_CIRCLE_MAX_RADIUS_MM {
        return None;
    }
    Some((uc, vc, radius))
}

pub fn extract_auto_weld_datums(program: &TpProgram, name_prefix: &str) -> Vec<VirtualWeldDatum> {
    let mut seams: Vec<Vec<u32>> = Vec::new();
    let mut current: Option<Vec<u32>> = None;
    let mut weld_active = false;
    let push_unique = |list: &mut Vec<u32>, id: u32| {
        if !list.contains(&id) {
            list.push(id);
        }
    };
    for line in &program.lines {
        if line.kind != "motion" || line.commented || line.pos_type.as_deref() != Some("P") {
            continue;
        }
        let Some(pos_id) = line.pos_index.filter(|id| *id > 0) else { continue };
        if cartesian_point(program, pos_id).is_none() {
            continue;
        }
        if line.weld_action.as_deref() == Some("start") {
            if let Some(seam) = current.take() {
                if !seam.is_empty() {
                    seams.push(seam);
                }
            }
            current = Some(vec![pos_id]);
            weld_active = true;
            continue;
        }
        if line.weld_action.as_deref() == Some("end") {
            let mut seam = current.take().unwrap_or_default();
            push_unique(&mut seam, pos_id);
            seams.push(seam);
            weld_active = false;
            continue;
        }
        if weld_active || line.motion_type.as_deref() == Some("A") {
            let seam = current.get_or_insert_with(Vec::new);
            push_unique(seam, pos_id);
        } else if let Some(seam) = current.take() {
            if !seam.is_empty() {
                seams.push(seam);
            }
        }
    }
    if let Some(seam) = current {
        if !seam.is_empty() {
            seams.push(seam);
        }
    }
    seams
        .into_iter()
        .filter(|pts| pts.len() >= 2)
        .enumerate()
        .map(|(idx, point_ids)| VirtualWeldDatum {
            id: format!("auto-seam-{}", idx + 1),
            name: format!("{name_prefix} {}", idx + 1),
            source: "auto".into(),
            point_ids,
            center_mode: "auto".into(),
            visible: true,
            show_plane: true,
            show_center: true,
            show_circle: true,
            plane_scale: DEFAULT_PLANE_SCALE,
            color: DEFAULT_COLORS[idx % DEFAULT_COLORS.len()].into(),
        })
        .collect()
}

pub fn evaluate_weld_datum(datum: &VirtualWeldDatum, program: Option<&TpProgram>) -> EvaluatedWeldDatum {
    let mut points = Vec::new();
    if let Some(program) = program {
        for pid in &datum.point_ids {
            if let Some(pt) = cartesian_point(program, *pid) {
                points.push(pt);
            }
        }
    }
    if points.is_empty() {
        return EvaluatedWeldDatum {
            datum: datum.clone(),
            valid: false,
            point_count: 0,
            fit_kind: "centroid".into(),
            center: Vec3::default(),
            centroid: Vec3::default(),
            normal: Vec3::new(0.0, 0.0, 1.0),
            u_axis: Vec3::new(1.0, 0.0, 0.0),
            v_axis: Vec3::new(0.0, 1.0, 0.0),
            tilt_deg: 0.0,
            radius_mm: None,
            diameter_mm: None,
            plane_size_mm: MIN_PLANE_SIZE_MM,
            plane_rms_mm: 0.0,
            plane_max_dev_mm: 0.0,
            radial_rms_mm: None,
            radial_max_dev_mm: None,
            deviations: Vec::new(),
        };
    }
    let n = points.len();
    let centroid = Vec3::new(
        points.iter().map(|p| p.xyz.x).sum::<f64>() / n as f64,
        points.iter().map(|p| p.xyz.y).sum::<f64>() / n as f64,
        points.iter().map(|p| p.xyz.z).sum::<f64>() / n as f64,
    );
    let avg_tool_z = average_tool_z(&points);
    if n < 3 {
        let hint = if n == 2 {
            let delta = vec_sub(points[1].xyz, points[0].xyz);
            if vec_len(delta) > 1e-4 {
                Some(normalize_or_fallback(delta, Vec3::new(1.0, 0.0, 0.0)))
            } else {
                None
            }
        } else {
            None
        };
        let normal = if avg_tool_z.z < 0.0 && vec_dot(avg_tool_z, Vec3::new(0.0, 0.0, 1.0)) == 0.0 {
            Vec3::new(0.0, 0.0, 1.0)
        } else {
            avg_tool_z
        };
        let (u_axis, v_axis) = build_tangent_basis(normal, hint);
        let tilt_deg = normal.z.abs().min(1.0).acos() * RAD_TO_DEG;
        let span = if n == 2 {
            vec_len(vec_sub(points[1].xyz, points[0].xyz))
        } else {
            0.0
        };
        return EvaluatedWeldDatum {
            datum: datum.clone(),
            valid: true,
            point_count: n,
            fit_kind: "centroid".into(),
            center: centroid,
            centroid,
            normal,
            u_axis,
            v_axis,
            tilt_deg,
            radius_mm: None,
            diameter_mm: None,
            plane_size_mm: MIN_PLANE_SIZE_MM.max(span * datum.plane_scale),
            plane_rms_mm: 0.0,
            plane_max_dev_mm: 0.0,
            radial_rms_mm: None,
            radial_max_dev_mm: None,
            deviations: points
                .iter()
                .map(|p| PointDatumDeviation {
                    pos_id: p.id,
                    plane_dev_mm: 0.0,
                    radial_dev_mm: None,
                })
                .collect(),
        };
    }

    let centered: Vec<Vec3> = points.iter().map(|p| vec_sub(p.xyz, centroid)).collect();
    let mut cxx = 0.0;
    let mut cyy = 0.0;
    let mut czz = 0.0;
    let mut cxy = 0.0;
    let mut cxz = 0.0;
    let mut cyz = 0.0;
    for d in &centered {
        cxx += d.x * d.x;
        cyy += d.y * d.y;
        czz += d.z * d.z;
        cxy += d.x * d.y;
        cxz += d.x * d.z;
        cyz += d.y * d.z;
    }
    let eigs = jacobi_eigen_3x3(cxx, cyy, czz, cxy, cxz, cyz);
    let mut normal = normalize_or_fallback(eigs[0].1, avg_tool_z);
    let align = vec_dot(normal, avg_tool_z);
    if align.abs() > 1e-4 {
        if align < 0.0 {
            normal = vec_scale(normal, -1.0);
        }
    } else if normal.z < 0.0 {
        normal = vec_scale(normal, -1.0);
    }
    let (u_axis, v_axis) = build_tangent_basis(normal, Some(eigs[2].1));
    let tilt_deg = normal.z.abs().min(1.0).acos() * RAD_TO_DEG;
    let mut uvs = Vec::new();
    let mut plane_devs = Vec::new();
    let mut min_u = f64::INFINITY;
    let mut max_u = f64::NEG_INFINITY;
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for d in &centered {
        let u = vec_dot(*d, u_axis);
        let v = vec_dot(*d, v_axis);
        uvs.push((u, v));
        plane_devs.push(vec_dot(*d, normal));
        min_u = min_u.min(u);
        max_u = max_u.max(u);
        min_v = min_v.min(v);
        max_v = max_v.max(v);
    }
    let circle = fit_circle_2d(&uvs);
    let has_arc = program
        .map(|prog| {
            prog.lines.iter().any(|line| {
                line.kind == "motion"
                    && !line.commented
                    && line.motion_type.as_deref() == Some("A")
                    && line.pos_index.map(|id| datum.point_ids.contains(&id)).unwrap_or(false)
            })
        })
        .unwrap_or(false);
    let mut circle_radial = None;
    let mut circle_radial_max = 0.0;
    let mut circle_radial_rms = 0.0;
    if let Some((uc, vc, radius)) = circle {
        let devs: Vec<f64> = uvs
            .iter()
            .map(|(u, v)| (u - uc).hypot(v - vc) - radius)
            .collect();
        circle_radial_rms = (devs.iter().map(|d| d * d).sum::<f64>() / n as f64).sqrt();
        circle_radial_max = devs.iter().map(|d| d.abs()).fold(0.0, f64::max);
        circle_radial = Some(devs);
    }
    let auto_wants_circle = circle
        .map(|(_, _, radius)| has_arc || circle_radial_max / radius <= AUTO_CIRCLE_MAX_REL_ERR)
        .unwrap_or(false);
    let use_circle = circle.is_some()
        && (datum.center_mode == "circle" || (datum.center_mode == "auto" && auto_wants_circle));
    let center = if use_circle {
        let (uc, vc, _) = circle.unwrap();
        vec_add(centroid, vec_add(vec_scale(u_axis, uc), vec_scale(v_axis, vc)))
    } else {
        centroid
    };
    let plane_rms = (plane_devs.iter().map(|d| d * d).sum::<f64>() / n as f64).sqrt();
    let plane_max = plane_devs.iter().map(|d| d.abs()).fold(0.0, f64::max);
    let span = (max_u - min_u)
        .max(max_v - min_v)
        .max(if use_circle { circle.unwrap().2 * 2.0 } else { 0.0 });
    EvaluatedWeldDatum {
        datum: datum.clone(),
        valid: true,
        point_count: n,
        fit_kind: if use_circle { "circle".into() } else { "centroid".into() },
        center,
        centroid,
        normal,
        u_axis,
        v_axis,
        tilt_deg,
        radius_mm: if use_circle { circle.map(|c| c.2) } else { None },
        diameter_mm: if use_circle { circle.map(|c| c.2 * 2.0) } else { None },
        plane_size_mm: MIN_PLANE_SIZE_MM.max(span * datum.plane_scale),
        plane_rms_mm: plane_rms,
        plane_max_dev_mm: plane_max,
        radial_rms_mm: if use_circle { Some(circle_radial_rms) } else { None },
        radial_max_dev_mm: if use_circle { Some(circle_radial_max) } else { None },
        deviations: points
            .iter()
            .enumerate()
            .map(|(i, pt)| PointDatumDeviation {
                pos_id: pt.id,
                plane_dev_mm: plane_devs[i],
                radial_dev_mm: if use_circle {
                    circle_radial.as_ref().map(|d| d[i])
                } else {
                    None
                },
            })
            .collect(),
    }
}

fn build_local_weld_frame(point: Vec3, evaluated: &EvaluatedWeldDatum) -> Basis {
    let d = vec_sub(point, evaluated.center);
    let d_plane = vec_sub(d, vec_scale(evaluated.normal, vec_dot(d, evaluated.normal)));
    let r_init = if vec_len(d_plane) > 1e-4 {
        normalize_or_fallback(d_plane, evaluated.u_axis)
    } else {
        evaluated.u_axis
    };
    let t_axis = normalize_or_fallback(vec_cross(evaluated.normal, r_init), evaluated.v_axis);
    let r_axis = normalize_or_fallback(vec_cross(t_axis, evaluated.normal), evaluated.u_axis);
    Basis {
        x_axis: r_axis,
        y_axis: t_axis,
        z_axis: evaluated.normal,
    }
}

pub fn compute_torch_angles_for_datum(
    pos: &Value,
    evaluated: &EvaluatedWeldDatum,
    work_angle_deg: f64,
    travel_angle_deg: f64,
    roll_deg: f64,
) -> (f64, f64, f64) {
    let point = Vec3::new(
        pos.get("x").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("y").and_then(Value::as_f64).unwrap_or(0.0),
        pos.get("z").and_then(Value::as_f64).unwrap_or(0.0),
    );
    let base = build_local_weld_frame(point, evaluated);
    let r_work = compute_tool_basis(0.0, work_angle_deg, 0.0);
    let r_travel = compute_tool_basis(-travel_angle_deg, 0.0, 0.0);
    let r_roll = compute_tool_basis(0.0, 0.0, roll_deg);
    let r_tool = cellcam_engine::math::mul_bases(
        base,
        cellcam_engine::math::mul_bases(r_work, cellcam_engine::math::mul_bases(r_travel, r_roll)),
    );
    let fallback_w = pos.get("w").and_then(Value::as_f64).unwrap_or(0.0);
    let fallback_r = pos.get("r").and_then(Value::as_f64).unwrap_or(0.0);
    let (w, p, r) = basis_to_euler_deg(r_tool, fallback_w, fallback_r);
    ((w * 1000.0).round() / 1000.0, (p * 1000.0).round() / 1000.0, (r * 1000.0).round() / 1000.0)
}
