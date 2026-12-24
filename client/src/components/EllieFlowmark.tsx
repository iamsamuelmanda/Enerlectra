// A decorative mark; the nearby tab or heading carries the accessible name.
export default function EllieFlowmark({ className, compact = false }: { className?: string; compact?: boolean }) {
  return <img className={className} src={compact ? "/ellie-flowmark-compact.svg" : "/ellie-flowmark.svg"} width={64} height={64} alt="" aria-hidden="true" draggable={false}/>;
}
