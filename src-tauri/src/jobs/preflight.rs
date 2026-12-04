use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::finish::move_target;
use super::output::{
    path_key, plan_output, same_path, BatchTime, FissionSlot, OutputPlan, OutputRequest,
};
use super::TaskSpec;
use crate::model::Settings;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundOutput {
    pub write: OutputPlan,
    pub destination: PathBuf,
    pub move_overwrite: bool,
    pub move_renamed: bool,
}

pub type BatchOutputs = HashMap<String, Result<Vec<RoundOutput>, String>>;

/// 按提交顺序分配写入与移回路径，避免同批任务的完成顺序改变文件名。
pub fn batch_outputs<'a>(
    tasks: impl ExactSizeIterator<Item = &'a TaskSpec> + Clone,
    settings: &Settings,
    output_dir: Option<&Path>,
    rounds: usize,
    started: BatchTime,
) -> BatchOutputs {
    let total = tasks.len();
    let mut reserved: HashSet<String> = tasks
        .clone()
        .map(|t| path_key(Path::new(&t.path)))
        .collect();
    tasks
        .enumerate()
        .map(|(index, task)| {
            let source = Path::new(&task.path);
            let mut outputs = Vec::new();
            let result = (1..=rounds).try_for_each(|round| {
                let write = plan_output(
                    &OutputRequest {
                        input: source,
                        source_root: task.source_root.as_deref().map(Path::new),
                        output_dir,
                        settings,
                        number: if task.number == 0 {
                            index + 1
                        } else {
                            task.number
                        },
                        total,
                        fission: FissionSlot {
                            round,
                            total: rounds,
                        },
                        started,
                    },
                    Path::exists,
                    |p| reserved.contains(&path_key(p)),
                )?;
                let mut destination = write.path.clone();
                let mut move_renamed = false;
                if settings.move_back {
                    let replace = settings.delete_source
                        && !outputs
                            .iter()
                            .any(|o: &RoundOutput| same_path(&o.destination, source));
                    destination = move_target(source, &write.path, settings, replace, |p| {
                        reserved.contains(&path_key(p))
                    })
                    .ok_or_else(|| format!("无法规划移回位置：{}", write.path.display()))?;
                    move_renamed = destination.file_name() != write.path.file_name();
                }
                let move_overwrite = !same_path(&destination, &write.path) && destination.exists();
                reserved.insert(path_key(&write.path));
                reserved.insert(path_key(&destination));
                outputs.push(RoundOutput {
                    write,
                    destination,
                    move_overwrite,
                    move_renamed,
                });
                Ok(())
            });
            (task.id.clone(), result.map(|()| outputs))
        })
        .collect()
}
