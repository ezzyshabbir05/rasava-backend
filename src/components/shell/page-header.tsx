/**
 * Page titles and subtitles are rendered centrally by AppShell.
 * This component intentionally never renders headings or titles — only
 * optional body-level toolbar actions for legacy pages that still pass them.
 */
export function PageHeader({
  actions,
}: {
  title?: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  if (!actions) return null;
  return <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>;
}
