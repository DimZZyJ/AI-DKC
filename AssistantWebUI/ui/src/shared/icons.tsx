/* Icon paths ported verbatim from web/index.html. Static markup, never model output. */
const paths: Record<string, string> = {
  settings:
    '<path d="M10 3h4l.6 2.4 2 .9 2.2-.9 2 3.4-1.6 1.7v2.9l1.6 1.7-2 3.4-2.2-.9-2 .9L14 21h-4l-.6-2.5-2-.9-2.2.9-2-3.4 1.6-1.7v-2.9L3.2 8.8l2-3.4 2.2.9 2-.9L10 3Z"/><circle cx="12" cy="12" r="3"/>',
  menu: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  check: '<path d="M6 3h9l4 4v14H6zM9 13l2 2 4-4"/>',
  generate: '<path d="M5 4h10l4 4v12H5zM9 12h6m-6 4h6"/>',
  circuit: '<path d="M4 6h16M8 6v6m8-6v6M6 12h4v5H6zm8 0h4v5h-4zm-6 5v3m8-3v3"/>',
  arrow: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  spark: '<path d="M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z"/>',
};

export function Icon({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: paths[name] ?? '' }}
    />
  );
}
