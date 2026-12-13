import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CardStatus } from '@/components/BoardCard';
import { SegmentedControl } from '@/components/SegmentedControl';

describe('CardStatus', () => {
  it('is the status words alone for assistive technology and for text matching; the dot is decoration', () => {
    const { container } = render(<CardStatus tone="partial">Partly analysed · 18 of 40 moves</CardStatus>);
    const paragraph = screen.getByText('Partly analysed · 18 of 40 moves');
    expect(paragraph.textContent).toBe('Partly analysed · 18 of 40 moves');
    expect(container.querySelector('span[aria-hidden="true"]')?.textContent).toBe('');
  });
});

describe('SegmentedControl', () => {
  const options = [
    { value: 'ALL', label: 'All' },
    { value: 'BLITZ', label: 'Blitz' },
  ] as const;

  it('names its group, marks the chosen option pressed and reports a different choice', () => {
    const onChange = vi.fn();
    render(<SegmentedControl label="Speed" options={options} value="ALL" onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Speed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Blitz' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Blitz' }));
    expect(onChange).toHaveBeenCalledWith('BLITZ');
  });
});
