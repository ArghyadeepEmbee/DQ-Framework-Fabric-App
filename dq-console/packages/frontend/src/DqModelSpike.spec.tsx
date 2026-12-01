import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DqModelSpike } from './DqModelSpike';

const queryHook = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/use-semantic-model-query', () => ({
  useSemanticModelQuery: queryHook,
}));

describe('DQ Model spike page', () => {
  beforeEach(() => {
    queryHook.mockReset();
  });

  it('renders the returned model columns and rows', () => {
    queryHook.mockReturnValue({
      data: {
        status: 'success',
        table: {
          columns: [{ name: '[dataset_id]', dataType: 'String' }],
          rows: [['silver.sales_orders']],
        },
        requestId: '',
      },
      error: undefined,
      isLoading: false,
      refetch: vi.fn(),
    });

    render(<DqModelSpike />);

    expect(screen.getByRole('columnheader', { name: '[dataset_id]' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'silver.sales_orders' })).toBeVisible();
  });

  it('shows categorized permission failures instead of a blank page', () => {
    queryHook.mockReturnValue({
      data: {
        status: 'error',
        error: { category: 'api', message: 'Build permission is missing.' },
        requestId: '',
      },
      error: new Error('Build permission is missing.'),
      isLoading: false,
      refetch: vi.fn(),
    });

    render(<DqModelSpike />);

    expect(screen.getByRole('alert')).toHaveTextContent('Query failed (api)');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Build permission is missing.'
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Each signed-in user needs Build permission on DQ Model.'
    );
  });
});
