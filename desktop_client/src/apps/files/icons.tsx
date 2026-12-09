"use client";
import { Archive, File, FileCode, FileText, Film, Folder, Image as ImageIcon, Link2, Music } from "lucide-react";
import { AUDIO_EXT, IMAGE_EXT, VIDEO_EXT, extOf } from "../_shared/util";

export interface Entry {
  name: string;
  path: string;
  type: "dir" | "file" | "link";
  size?: number;
  mtime?: number;
  mode?: number | string;
  mime?: string;
  hidden?: boolean;
  is_image?: boolean;
  is_text?: boolean;
  /** trash only */
  original_path?: string;
  deleted_at?: string | number;
  /** symbolic links only */
  link_target?: string;
  target_is_dir?: boolean;
}

/** True for real folders and for symbolic links that point at a folder. */
export const isDirLike = (e: Pick<Entry, "type" | "target_is_dir">): boolean => e.type === "dir" || !!e.target_is_dir;

const CODE = new Set(["js", "ts", "tsx", "jsx", "py", "json", "html", "css", "sh", "rs", "go", "c", "cpp", "h", "java", "yml", "yaml", "toml", "sql", "md"]);
const ARCH = new Set(["zip", "tar", "gz", "xz", "bz2", "7z", "rar", "deb"]);

export function kindOf(e: Entry): "dir" | "image" | "audio" | "video" | "code" | "text" | "archive" | "link" | "file" {
  if (isDirLike(e)) return "dir";
  const x = extOf(e.name);
  if (e.is_image || e.mime?.startsWith("image/") || IMAGE_EXT.has(x)) return "image";
  if (e.mime?.startsWith("audio/") || AUDIO_EXT.has(x)) return "audio";
  if (e.mime?.startsWith("video/") || VIDEO_EXT.has(x)) return "video";
  if (CODE.has(x)) return "code";
  if (ARCH.has(x)) return "archive";
  if (e.is_text || x === "txt" || x === "log") return "text";
  if (e.type === "link") return "link";
  return "file";
}

const COLORS: Record<string, string> = {
  dir: "#fbbf24",
  image: "#f472b6",
  audio: "#a78bfa",
  video: "#fb7185",
  code: "#38bdf8",
  text: "#94a3b8",
  archive: "#fb923c",
  link: "#2dd4bf",
  file: "#94a3b8",
};

export function FileIcon({ entry, size = 20 }: { entry: Entry; size?: number }) {
  const k = kindOf(entry);
  const props = { size, color: COLORS[k], strokeWidth: 1.75 } as const;
  switch (k) {
    case "dir": return <Folder {...props} fill="currentColor" fillOpacity={0.18} />;
    case "image": return <ImageIcon {...props} />;
    case "audio": return <Music {...props} />;
    case "video": return <Film {...props} />;
    case "code": return <FileCode {...props} />;
    case "text": return <FileText {...props} />;
    case "archive": return <Archive {...props} />;
    case "link": return <Link2 {...props} />;
    default: return <File {...props} />;
  }
}
