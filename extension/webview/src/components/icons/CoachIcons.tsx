import { TrainerIconBase,type TrainerIconProps } from "./TrainerIconBase";

type CoachIconProps = Omit<TrainerIconProps, "children" | "active">;

// Coach icons keep their historical 16-grid drawings but render on the single
// TrainerIconBase grammar (1.4 currentColor stroke); optical size stays 16.
function CoachIconBase({ size = 16, ...props }: CoachIconProps) {
  return <TrainerIconBase size={size} viewBox="0 0 16 16" {...props} />;
}

export function TerminalIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m3.5 4.5 3.2 3.5-3.2 3.5" />
      <path d="M8.5 11.5h4" />
    </CoachIconBase>
  );
}

export function ComposeIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M3.4 11.8 4 9.4 10.7 2.7a1.2 1.2 0 0 1 1.7 0l.9.9a1.2 1.2 0 0 1 0 1.7L6.6 12 4.2 12.6z" />
      <path d="M9.9 3.5 12.5 6.1" />
    </CoachIconBase>
  );
}

/** Finder-style I-beam + label bar glyph for inline rename actions. */
export function EditRenameIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <rect x="2.2" y="4.2" width="11.6" height="7.6" rx="1.6" />
      <path d="M9.5 2.6h3" />
      <path d="M9.5 13.4h3" />
      <path d="M11 2.6v10.8" />
    </CoachIconBase>
  );
}

export function SendIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 12.25V3.75" />
      <path d="M4.75 7.15 8 3.75l3.25 3.4" />
    </CoachIconBase>
  );
}

export function FileIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M5 2.5h4l2 2v9H5z" />
      <path d="M9 2.5v2h2" />
      <path d="M6.5 7h3" />
      <path d="M6.5 9h3" />
      <path d="M6.5 11h2.2" />
    </CoachIconBase>
  );
}

export function UploadIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 11.4V4.4" />
      <path d="M5.2 7.1 8 4.4l2.8 2.7" />
      <path d="M3.4 12.4h9.2" />
    </CoachIconBase>
  );
}

export function AttachmentIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M11.6 6.2 7 10.8a2.6 2.6 0 1 1-3.7-3.7l4.9-4.9a1.9 1.9 0 1 1 2.7 2.7L6.4 9.4a1.1 1.1 0 1 1-1.6-1.6l3.8-3.8" />
    </CoachIconBase>
  );
}

export function CloseIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m4.2 4.2 7.6 7.6" />
      <path d="m11.8 4.2-7.6 7.6" />
    </CoachIconBase>
  );
}

export function PlusIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 3.5v9" />
      <path d="M3.5 8h9" />
    </CoachIconBase>
  );
}

export function DiagnosticsIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 2.6 13.1 12H2.9L8 2.6z" />
      <path d="M8 5.9v2.8" />
      <circle cx="8" cy="10.5" r="0.8" fill="currentColor" stroke="none" />
    </CoachIconBase>
  );
}

export function PlanIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M4.2 3.3h7.6" />
      <path d="M4.2 6.5h7.6" />
      <path d="M4.2 9.7h4.5" />
      <path d="M3 2.2h10v11.6H3z" />
    </CoachIconBase>
  );
}

export function ArrowRightIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M3 8h9.2" />
      <path d="m9 4.3 3.7 3.7L9 11.7" />
    </CoachIconBase>
  );
}

export function ChevronDownIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
    </CoachIconBase>
  );
}

export function ChevronLeftIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m9.5 4.5-3.5 3.5 3.5 3.5" />
    </CoachIconBase>
  );
}

export function ChevronRightIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m6.5 4.5 3.5 3.5-3.5 3.5" />
    </CoachIconBase>
  );
}

export function SearchIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <circle cx="7" cy="7" r="3.6" />
      <path d="M9.8 9.8 12.5 12.5" />
    </CoachIconBase>
  );
}

export function RefreshIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M12.1 6V2.9H9" />
      <path d="M12 8A4 4 0 1 1 10.8 5" />
    </CoachIconBase>
  );
}

export function FolderIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M2.8 4.4h3l1.2 1.3h6.2v6.1H2.8z" />
      <path d="M2.8 4h3.6l1 1.1h5.8" />
    </CoachIconBase>
  );
}

export function LinkIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M6.2 9.8 4.9 11a2 2 0 1 1-2.8-2.8L4 6.4a2 2 0 0 1 2.8 0" />
      <path d="m9.8 6.2 1.3-1.3a2 2 0 0 1 2.8 2.8L12 9.6a2 2 0 0 1-2.8 0" />
      <path d="M5.9 10.1 10.1 5.9" />
    </CoachIconBase>
  );
}

export function ShareIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <circle cx="12.4" cy="4" r="1.9" />
      <circle cx="3.8" cy="8" r="1.9" />
      <circle cx="12.4" cy="12" r="1.9" />
      <path d="m5.4 7 5.4-2.3" />
      <path d="m5.4 9 5.4 2.3" />
    </CoachIconBase>
  );
}

export function TrashIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M4.5 5.2h7" />
      <path d="M6.1 5.2V3.8h3.8v1.4" />
      <path d="m5.2 5.2.5 6.8h4.6l.5-6.8" />
      <path d="M7 6.8v3.7" />
      <path d="M9 6.8v3.7" />
    </CoachIconBase>
  );
}

export function CheckIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="m3.5 8.2 2.9 2.9 6.1-6.2" />
    </CoachIconBase>
  );
}

export function CheckMarkIcon(props: CoachIconProps) {
  return <CheckIcon {...props} />;
}

export function XMarkIcon(props: CoachIconProps) {
  return <CloseIcon {...props} />;
}

export function WarningIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 2.6 13.1 12H2.9L8 2.6z" />
      <path d="M8 5.7v2.8" />
      <circle cx="8" cy="10.4" r="0.8" fill="currentColor" stroke="none" />
    </CoachIconBase>
  );
}

export function EyeIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M1.9 8s2.2-3.6 6.1-3.6S14.1 8 14.1 8s-2.2 3.6-6.1 3.6S1.9 8 1.9 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </CoachIconBase>
  );
}

export function PlayIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M5.4 4.2 11.4 8l-6 3.8z" fill="currentColor" stroke="none" />
    </CoachIconBase>
  );
}

export function SquareIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <rect x="4" y="4" width="8" height="8" rx="1.4" />
    </CoachIconBase>
  );
}

export function BooksIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M3 4.4h3.4l1.2 1.3H13v6.8H3z" />
    </CoachIconBase>
  );
}

export function LightningIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8.9 2.8 4.8 8h2.8l-.5 5.2 4.1-5.2H8.4z" />
    </CoachIconBase>
  );
}

export function TargetIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <circle cx="8" cy="8" r="4.8" />
      <circle cx="8" cy="8" r="2.5" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </CoachIconBase>
  );
}

export function SkillCubeIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M8 2.4 13.6 5.5v5.3L8 14 2.4 10.8V5.5z" />
      <path d="M2.4 5.5 8 8.6l5.6-3.1M8 8.6V14" />
    </CoachIconBase>
  );
}

export function PageIcon(props: CoachIconProps) {
  return <FileIcon {...props} />;
}

/* Legacy 16-box gear kept for not-yet-migrated surfaces; the canonical
 * gear lives in ../icons/navigation/settingsNav (SettingsIcon /
 * SettingsPreferencesIcon). */
export function GearIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M6.6 1.8h2.8l.4 1.7c.4.1.8.3 1.1.6l1.7-.6 1.2 2.1-1.3 1.1c.1.4.1.8.1 1.3s0 .9-.1 1.3l1.3 1.1-1.2 2.1-1.7-.6c-.3.3-.7.5-1.1.6l-.4 1.7H6.6l-.4-1.7c-.4-.1-.8-.3-1.1-.6l-1.7.6-1.2-2.1 1.3-1.1A5 5 0 0 1 3.4 8c0-.4 0-.9.1-1.3L2.2 5.6 3.4 3.5l1.7.6c.3-.3.7-.5 1.1-.6z" />
      <circle cx="8" cy="8" r="1.9" />
    </CoachIconBase>
  );
}

export function ResourcesIcon(props: CoachIconProps) {
  return <BooksIcon {...props} />;
}

/* Surface controls: expand a workbench view into an editor tab, or collapse
   the editor panel back into the sidebar. Same 16-grid outline grammar. */
export function ExpandPanelIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <path d="M9.5 2.6h3.9v3.9" />
      <path d="M13.4 2.6 7.9 8.1" />
      <path d="M6.2 3.4H3.7A1.2 1.2 0 0 0 2.5 4.6v7.8a1.2 1.2 0 0 0 1.2 1.2h7.8a1.2 1.2 0 0 0 1.2-1.2V9.8" />
    </CoachIconBase>
  );
}

export function CollapsePanelIcon(props: CoachIconProps) {
  return (
    <CoachIconBase {...props}>
      <rect x="2.5" y="3.3" width="4.8" height="9.4" rx="1.2" />
      <path d="M13.4 8H7.7" />
      <path d="m10.1 5.6-2.4 2.4 2.4 2.4" />
    </CoachIconBase>
  );
}

