// Previous-stage verdicts written by the DQ engine (dbo.quarantine_suggestion.verdict) -> short label + colour class.
export const VERDICT: Record<string, { label: string; cls: string }> = {
  source_issue: { label: 'Source issue', cls: 'sg-source' },
  source_issue_and_changed: { label: 'Source issue + changed', cls: 'sg-source' },
  changed_in_transformation: { label: 'Changed in transformation', cls: 'sg-transform' },
  combined_at_this_stage: { label: 'Created by combining rows', cls: 'sg-transform' },
  created_at_this_stage: { label: 'Not in previous stage', cls: 'sg-new' },
  not_comparable: { label: 'Not comparable', cls: 'sg-na' },
};

export const verdictOf = (v: string) => VERDICT[v] ?? { label: v.replace(/_/g, ' '), cls: 'sg-na' };

/** Text shown when a record has no suggestion row. */
export const NO_SUGGESTION = 'No comparison yet. Set a previous stage on the dataset (Datasets → Edit) and run the checks again.';
