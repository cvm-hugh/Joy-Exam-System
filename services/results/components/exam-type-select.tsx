'use client';
import { EXAM_TYPES, type ExamType } from '@/lib/templates';

export function ExamTypeSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: ExamType;
  onChange: (value: ExamType) => void;
  disabled?: boolean;
}) {
  return (
    <label className="template-select">
      <span>考试类型</span>
      <select
        aria-label="考试类型"
        className="exam-type-select"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ExamType)}
      >
        {EXAM_TYPES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </label>
  );
}
