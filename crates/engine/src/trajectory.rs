use serde::{Deserialize, Serialize};

use crate::ir::{CamPoint, CamProgram};
use crate::math::{lerp, vec_add, vec_cross, vec_dot, vec_len, vec_scale, vec_sub, Vec3};

pub const DEFAULT_JOINT_MM_PER_SEC: f64 = 450.0;
pub const DEFAULT_LINEAR_MM_PER_SEC: f64 = 250.0;
pub const DEFAULT_WELD_MM_PER_SEC: f64 = 12.0;
pub const MIN_SEGMENT_DURATION_SEC: f64 = 0.2;
pub const ARC_SAMPLES_PER_SEG: usize = 28;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrajectoryWaypoint {
    pub line_number: u32,
    pub point_id: u32,
    pub xyz: Vec3,
    pub weld_on: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrajectorySegment {
    pub from_id: u32,
    pub to_id: u32,
    pub line_number: u32,
    pub samples: Vec<Vec3>,
    pub length_mm: f64,
    pub weld_on: bool,
    pub start_time: f64,
    pub end_time: f64,
    pub duration: f64,
    pub motion_type: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrajectoryData {
    pub segments: Vec<TrajectorySegment>,
    pub waypoints: Vec<TrajectoryWaypoint>,
    pub line_to_time: std::collections::BTreeMap<u32, f64>,
    pub total_duration: f64,
}

fn sample_three_point_arc(a: Vec3, b: Vec3, c: Vec3, take_first_half: bool, steps: usize) -> Vec<Vec3> {
    let r1 = vec_sub(b, a);
    let r2 = vec_sub(c, a);
    let n = vec_cross(r1, r2);
    let n_len_sq = vec_dot(n, n);
    if n_len_sq < 1e-3 {
        let (s, e) = if take_first_half { (a, b) } else { (b, c) };
        return (0..=steps)
            .map(|i| {
                let u = i as f64 / steps as f64;
                Vec3::new(lerp(s.x, e.x, u), lerp(s.y, e.y, u), lerp(s.z, e.z, u))
            })
            .collect();
    }
    let r1_sq = vec_dot(r1, r1);
    let r2_sq = vec_dot(r2, r2);
    let term1 = vec_scale(vec_cross(n, r1), r2_sq);
    let term2 = vec_scale(vec_cross(r2, n), r1_sq);
    let center_offset = vec_scale(vec_add(term1, term2), 1.0 / (2.0 * n_len_sq));
    let center = vec_add(a, center_offset);
    let radius = vec_len(center_offset);
    let n_hat = vec_scale(n, 1.0 / n_len_sq.sqrt());
    let e1 = vec_scale(vec_sub(a, center), 1.0 / radius);
    let e2 = vec_cross(n_hat, e1);
    let angle_of = |pt: Vec3| {
        let d = vec_sub(pt, center);
        let ang = vec_dot(d, e2).atan2(vec_dot(d, e1));
        if ang < 0.0 {
            ang + std::f64::consts::PI * 2.0
        } else {
            ang
        }
    };
    let ang_b = angle_of(b);
    let ang_c = angle_of(c);
    let a0 = if take_first_half { 0.0 } else { ang_b };
    let mut a1 = if take_first_half { ang_b } else { ang_c };
    if a1 < a0 {
        a1 += std::f64::consts::PI * 2.0;
    }
    (0..=steps)
        .map(|k| {
            let theta = lerp(a0, a1, k as f64 / steps as f64);
            let dir = vec_add(vec_scale(e1, theta.cos()), vec_scale(e2, theta.sin()));
            vec_add(center, vec_scale(dir, radius))
        })
        .collect()
}

fn segment_duration(dist_mm: f64, motion_type: &str, speed: f64, speed_unit: &str) -> f64 {
    if dist_mm < 0.01 {
        return MIN_SEGMENT_DURATION_SEC;
    }
    let mut speed_mm_sec = DEFAULT_LINEAR_MM_PER_SEC;
    if motion_type == "joint" {
        speed_mm_sec = DEFAULT_JOINT_MM_PER_SEC * (speed / 100.0).max(0.1);
    } else if speed_unit == "WELD_SPEED" {
        speed_mm_sec = DEFAULT_WELD_MM_PER_SEC;
    } else if speed_unit == "cm/min" && speed > 0.0 {
        speed_mm_sec = (speed * 10.0) / 60.0;
    } else if speed_unit == "mm/min" && speed > 0.0 {
        speed_mm_sec = speed / 60.0;
    } else if speed_unit == "mm/sec" && speed > 0.0 {
        speed_mm_sec = speed;
    }
    (dist_mm / speed_mm_sec).max(MIN_SEGMENT_DURATION_SEC)
}

pub fn build_trajectory(program: &CamProgram) -> TrajectoryData {
    let mut waypoints = Vec::new();
    let mut weld_active = false;
    for instr in &program.instructions {
        let Some(motion) = &instr.motion else { continue };
        if instr.commented {
            continue;
        }
        let Some(point) = program.points.get(&motion.point_id) else { continue };
        if point.kind != "cartesian" {
            continue;
        }
        let mut seg_weld_on = weld_active;
        match instr.process_event.as_deref() {
            Some("weld.start") => weld_active = true,
            Some("weld.end") => {
                seg_weld_on = true;
                weld_active = false;
            }
            _ => {}
        }
        waypoints.push((
            instr.index,
            motion.clone(),
            point.clone(),
            seg_weld_on,
            weld_active,
            instr.native.clone(),
        ));
    }

    let mut data = TrajectoryData::default();
    if let Some(first) = waypoints.first() {
        data.line_to_time.insert(first.0, 0.0);
        data.waypoints.push(TrajectoryWaypoint {
            line_number: first.0,
            point_id: first.2.id,
            xyz: first.2.xyz,
            weld_on: first.4,
        });
    }

    let mut time_cursor = 0.0;
    for m in 1..waypoints.len() {
        let prev = &waypoints[m - 1];
        let curr = &waypoints[m];
        data.waypoints.push(TrajectoryWaypoint {
            line_number: curr.0,
            point_id: curr.2.id,
            xyz: curr.2.xyz,
            weld_on: curr.4,
        });

        let mut samples = sample_native_arc(prev.2.xyz, curr.2.xyz, &curr.5);
        if samples.is_none() && curr.1.motion_type == "arc" {
            if m >= 2 && prev.1.motion_type == "arc" {
                samples = Some(sample_three_point_arc(
                    waypoints[m - 2].2.xyz,
                    prev.2.xyz,
                    curr.2.xyz,
                    false,
                    ARC_SAMPLES_PER_SEG,
                ));
            } else if m + 1 < waypoints.len() && waypoints[m + 1].1.motion_type == "arc" {
                samples = Some(sample_three_point_arc(
                    prev.2.xyz,
                    curr.2.xyz,
                    waypoints[m + 1].2.xyz,
                    true,
                    ARC_SAMPLES_PER_SEG,
                ));
            }
        }
        let samples = samples.unwrap_or_else(|| vec![prev.2.xyz, curr.2.xyz]);
        let mut length_mm = 0.0;
        for s in 1..samples.len() {
            length_mm += vec_len(vec_sub(samples[s], samples[s - 1]));
        }
        let duration = segment_duration(length_mm, &curr.1.motion_type, curr.1.speed, &curr.1.speed_unit);
        data.segments.push(TrajectorySegment {
            from_id: prev.2.id,
            to_id: curr.2.id,
            line_number: curr.0,
            samples,
            length_mm,
            weld_on: curr.3 || curr.1.motion_type == "arc",
            start_time: time_cursor,
            end_time: time_cursor + duration,
            duration,
            motion_type: curr.1.motion_type.clone(),
        });
        time_cursor += duration;
        data.line_to_time.insert(curr.0, time_cursor);
    }
    data.total_duration = time_cursor;
    data
}

fn sample_native_arc(start: Vec3, end: Vec3, native: &serde_json::Value) -> Option<Vec<Vec3>> {
    let arc = native.get("arc")?;
    let center = Vec3::new(
        arc.get("cx")?.as_f64()?,
        arc.get("cy")?.as_f64()?,
        arc.get("cz")?.as_f64()?,
    );
    let clockwise = arc.get("clockwise").and_then(|v| v.as_bool()).unwrap_or(true);
    let plane = arc.get("plane").and_then(|v| v.as_str()).unwrap_or("xy");
    Some(sample_center_arc(start, end, center, clockwise, plane, ARC_SAMPLES_PER_SEG))
}

fn sample_center_arc(
    start: Vec3,
    end: Vec3,
    center: Vec3,
    clockwise: bool,
    plane: &str,
    steps: usize,
) -> Vec<Vec3> {
    let (s0, s1, e0, e1, c0, c1) = match plane {
        "xz" => (start.x, start.z, end.x, end.z, center.x, center.z),
        "yz" => (start.y, start.z, end.y, end.z, center.y, center.z),
        _ => (start.x, start.y, end.x, end.y, center.x, center.y),
    };
    let start_ang = (s1 - c1).atan2(s0 - c0);
    let mut end_ang = (e1 - c1).atan2(e0 - c0);
    let radius = ((s0 - c0).powi(2) + (s1 - c1).powi(2)).sqrt();
    if radius < 1e-9 {
        return vec![start, end];
    }
    if clockwise {
        if end_ang >= start_ang {
            end_ang -= std::f64::consts::PI * 2.0;
        }
    } else if end_ang <= start_ang {
        end_ang += std::f64::consts::PI * 2.0;
    }
    if (start.x - end.x).abs() < 1e-9 && (start.y - end.y).abs() < 1e-9 && (start.z - end.z).abs() < 1e-9 {
        end_ang = if clockwise {
            start_ang - std::f64::consts::PI * 2.0
        } else {
            start_ang + std::f64::consts::PI * 2.0
        };
    }
    (0..=steps)
        .map(|k| {
            let t = k as f64 / steps as f64;
            let ang = start_ang + (end_ang - start_ang) * t;
            let a = c0 + radius * ang.cos();
            let b = c1 + radius * ang.sin();
            let z_lerp = start.z + (end.z - start.z) * t;
            match plane {
                "xz" => Vec3::new(a, start.y + (end.y - start.y) * t, b),
                "yz" => Vec3::new(start.x + (end.x - start.x) * t, a, b),
                _ => Vec3::new(a, b, z_lerp),
            }
        })
        .collect()
}

pub fn cartesian_points(program: &CamProgram) -> Vec<&CamPoint> {
    program
        .points
        .values()
        .filter(|p| p.kind == "cartesian")
        .collect()
}
