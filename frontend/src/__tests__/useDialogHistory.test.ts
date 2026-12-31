import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useDialogHistory } from '@/hooks/useDialogHistory';

it('keeps the marks of the page behind, so Forward to the dialog still finds its practice', () => {
  window.history.replaceState({ practiceKey: 'drill-1', similarLink: 'link-1' }, '');
  renderHook(() => useDialogHistory(true, vi.fn()));
  expect(window.history.state).toEqual({ dialog: true, practiceKey: 'drill-1', similarLink: 'link-1' });
});
