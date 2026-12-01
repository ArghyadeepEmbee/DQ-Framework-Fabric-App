import { useSemanticModelQuery } from '@/hooks/use-semantic-model-query';
import { SemanticModelQueryError } from '@/lib/semantic-model-errors';
import scoreQuery from '@/queries/spike/dq-score-daily.dax?raw';

function displayValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '—';
  }

  return value instanceof Date ? value.toISOString() : String(value);
}

export function DqModelSpike() {
  const { data, error, isLoading, refetch } = useSemanticModelQuery({
    connection: 'dqmodel',
    query: scoreQuery,
  });

  const queryFailure = data?.status === 'error' ? data.error : undefined;
  if (isLoading && !data) {
    return (
      <main className="min-h-screen bg-background p-600 text-foreground">
        <h1 className="text-600 font-semibold">DQ Model connection test</h1>
        <p role="status" className="mt-400 text-muted-foreground">
          Loading score rows…
        </p>
      </main>
    );
  }

  if (queryFailure || error) {
    const category =
      queryFailure?.category ??
      (error instanceof SemanticModelQueryError ? error.category : 'unknown');
    const message = queryFailure?.message ?? error?.message ?? 'Query failed.';

    return (
      <main className="min-h-screen bg-background p-600 text-foreground">
        <h1 className="text-600 font-semibold">DQ Model connection test</h1>
        <section
          role="alert"
          className="mt-400 max-w-3xl rounded-lg border border-destructive bg-card p-500"
        >
          <h2 className="font-semibold">Query failed ({category})</h2>
          <p className="mt-200 break-words">{message}</p>
          <p className="mt-300 text-muted-foreground">
            Each signed-in user needs Build permission on DQ Model. Ask the
            model owner to grant it, then retry.
          </p>
          <button
            type="button"
            className="mt-400 rounded-md border border-border px-400 py-200 font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => void refetch()}
          >
            Retry query
          </button>
        </section>
      </main>
    );
  }

  if (!data || data.status !== 'success') {
    return (
      <main className="min-h-screen bg-background p-600 text-foreground">
        <h1 className="text-600 font-semibold">DQ Model connection test</h1>
        <p className="mt-400 text-muted-foreground">
          The model returned no score rows.
        </p>
      </main>
    );
  }

  const { columns, rows } = data.table;

  return (
    <main className="min-h-screen bg-background p-600 text-foreground">
      <header className="mb-500 flex flex-wrap items-center justify-between gap-300">
        <div>
          <h1 className="text-600 font-semibold">DQ Model connection test</h1>
          <p className="mt-100 text-muted-foreground">
            {rows.length} bounded rows from dq_score_daily
          </p>
        </div>
        <button
          type="button"
          className="rounded-md border border-border px-400 py-200 font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => void refetch()}
        >
          Refresh
        </button>
      </header>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-500 text-muted-foreground">
          No score rows are available.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full border-collapse text-left text-200">
            <thead className="bg-muted">
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.name}
                    scope="col"
                    className="whitespace-nowrap border-b border-border px-300 py-200 font-semibold"
                  >
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={`${displayValue(row[0])}-${rowIndex}`}>
                  {row.map((value, columnIndex) => (
                    <td
                      key={`${columns[columnIndex]?.name ?? columnIndex}`}
                      className="whitespace-nowrap border-b border-border px-300 py-200"
                    >
                      {displayValue(value)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
