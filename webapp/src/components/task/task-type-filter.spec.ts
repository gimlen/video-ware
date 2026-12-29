import { describe, expect, it } from 'vitest';
import { TaskType } from '@project/shared';
import {
  formatTaskType,
  taskTypeFilterPredicate,
  TASK_TYPE_OPTIONS,
} from './task-type-filter';

describe('local narration task filter', () => {
  it('exposes Generate Voice-over in the workspace task type filter', () => {
    expect(TASK_TYPE_OPTIONS).toContainEqual({
      value: TaskType.GENERATE_SPEECH,
      label: 'Generate Voice-over',
    });
  });

  it('matches generate_speech when that type is selected', () => {
    expect(taskTypeFilterPredicate(TaskType.GENERATE_SPEECH)(TaskType.GENERATE_SPEECH)).toBe(true);
    expect(taskTypeFilterPredicate(TaskType.GENERATE_SPEECH)(TaskType.PROCESS_UPLOAD)).toBe(false);
  });

  it('formats the speech task with a user-facing label', () => {
    expect(formatTaskType(TaskType.GENERATE_SPEECH)).toBe('Generate Voice-over');
  });
});
