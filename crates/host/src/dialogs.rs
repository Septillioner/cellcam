use std::path::{Path, PathBuf};

fn apply_filters(mut dialog: rfd::FileDialog, filters: &[(String, Vec<String>)]) -> rfd::FileDialog {
    for (name, exts) in filters {
        let ext_refs: Vec<&str> = exts.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(name, &ext_refs);
    }
    dialog
}

pub fn ask_open_file(title: &str, filters: &[(String, Vec<String>)], initial_dir: &Path) -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new().set_title(title);
    if initial_dir.is_dir() {
        dialog = dialog.set_directory(initial_dir);
    }
    apply_filters(dialog, filters).pick_file()
}

pub fn ask_save_file(
    title: &str,
    default_name: &str,
    filters: &[(String, Vec<String>)],
    initial_dir: &Path,
) -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new()
        .set_title(title)
        .set_file_name(default_name);
    if initial_dir.is_dir() {
        dialog = dialog.set_directory(initial_dir);
    }
    apply_filters(dialog, filters).save_file()
}
