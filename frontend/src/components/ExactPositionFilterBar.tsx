'use client';

import React from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { PANEL, PanelHeader } from './Panel';
import { SegmentedControl } from './SegmentedControl';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS, EVALUATION_LOSS_NAMES } from '@/utils/severityNames';
import type { ColorFilter } from '@/types/puzzle';

export type PhaseFilter = 'ALL' | 'OPENING' | 'MIDDLEGAME' | 'ENDGAME';
export type SpeedFilter = 'ALL' | 'BULLET' | 'BLITZ' | 'RAPID' | 'CLASSICAL';

const THRESHOLDS = (Object.keys(EVALUATION_LOSS_LOWER_BOUNDS_PAWNS) as (keyof typeof EVALUATION_LOSS_LOWER_BOUNDS_PAWNS)[]).map(
  (band) => ({
    value: EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[band],
    label: `${EVALUATION_LOSS_NAMES[band]} (${EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[band].toFixed(2)}+ pawns)`,
  })
);
const COLORS: Array<{ value: ColorFilter; label: string }> = [
  { value: 'BOTH', label: 'Both Sides' },
  { value: 'WHITE', label: 'White' },
  { value: 'BLACK', label: 'Black' },
];

export function FilterSelect({ label, value, onChange, children }: { label: string; value: string | number; onChange: (value: string) => void; children: React.ReactNode }) {
  return (
    <div className="relative">
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="appearance-none bg-surface-container hover:bg-surface-container-high border border-outline-variant rounded-lg pl-2.5 pr-7 py-1 text-caption text-on-surface cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-primary"
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-outline w-3.5 h-3.5" />
    </div>
  );
}

export function SideButtons({ value, onChange }: { value: ColorFilter; onChange: (color: ColorFilter) => void }) {
  return <SegmentedControl label="Side" options={COLORS} value={value} onChange={onChange} />;
}

export interface ExactPositionFilters {
  color: ColorFilter;
  phase: PhaseFilter;
  speed: SpeedFilter;
  minEvalLoss: number;
  minMistakeCount: number;
}

export function ExactPositionFilterBar({ value, onChange }: { value: ExactPositionFilters; onChange: (change: Partial<ExactPositionFilters>) => void }) {
  return (
    <section role="region" aria-label="Filter positions" className={PANEL}>
      <PanelHeader icon={SlidersHorizontal} title="Filter positions" />
      <div className="flex flex-wrap items-center gap-3">
        <SideButtons value={value.color} onChange={(color) => onChange({ color })} />
        <FilterSelect label="Filter by Phase" value={value.phase} onChange={(phase) => onChange({ phase: phase as PhaseFilter })}>
          <option value="ALL">Phase: All Phases</option>
          <option value="OPENING">Opening</option>
          <option value="MIDDLEGAME">Middlegame</option>
          <option value="ENDGAME">Endgame</option>
        </FilterSelect>
        <FilterSelect label="Filter by Speed" value={value.speed} onChange={(speed) => onChange({ speed: speed as SpeedFilter })}>
          <option value="ALL">Speed: All Speeds</option>
          <option value="BULLET">Bullet</option>
          <option value="BLITZ">Blitz</option>
          <option value="RAPID">Rapid</option>
          <option value="CLASSICAL">Classical</option>
        </FilterSelect>
        <FilterSelect label="Filter by Threshold" value={value.minEvalLoss} onChange={(next) => onChange({ minEvalLoss: Number(next) })}>
          {THRESHOLDS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </FilterSelect>
        <span className="flex items-center gap-1.5 text-caption font-semibold text-on-surface-variant">
          Min mistakes
          <FilterSelect label="Filter by Min Mistakes" value={value.minMistakeCount} onChange={(next) => onChange({ minMistakeCount: Number(next) })}>
            <option value={1}>1</option>
            <option value={3}>3</option>
            <option value={5}>5+</option>
          </FilterSelect>
        </span>
      </div>
    </section>
  );
}
