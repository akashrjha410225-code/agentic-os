import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection, crosshairCursor } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, type LanguageSupport } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";

export const wrapCompartment = new Compartment();
export const readOnlyCompartment = new Compartment();

export function languageFor(path: string): { name: string; ext: () => LanguageSupport | null } {
  const b = path.split("/").pop() ?? path;
  const x = b.includes(".") ? b.split(".").pop()!.toLowerCase() : "";
  switch (x) {
    case "js": case "mjs": case "cjs": return { name: "JavaScript", ext: () => javascript() };
    case "jsx": return { name: "JavaScript React", ext: () => javascript({ jsx: true }) };
    case "ts": return { name: "TypeScript", ext: () => javascript({ typescript: true }) };
    case "tsx": return { name: "TypeScript React", ext: () => javascript({ typescript: true, jsx: true }) };
    case "py": return { name: "Python", ext: () => python() };
    case "json": case "jsonc": return { name: "JSON", ext: () => json() };
    case "md": case "markdown": return { name: "Markdown", ext: () => markdown() };
    case "html": case "htm": case "svg": case "xml": return { name: x === "xml" ? "XML" : "HTML", ext: () => html() };
    case "css": case "scss": return { name: "CSS", ext: () => css() };
    case "sh": case "bash": case "zsh": return { name: "Shell", ext: () => null };
    case "yml": case "yaml": return { name: "YAML", ext: () => null };
    case "toml": case "ini": case "conf": return { name: "Config", ext: () => null };
    case "": return { name: "Plain Text", ext: () => null };
    default: return { name: x.toUpperCase(), ext: () => null };
  }
}

export const themeCompartment = new Compartment();

function glass(dark: boolean): Extension {
  return Prec.highest(
    EditorView.theme({
      "&": { backgroundColor: "transparent", height: "100%", fontSize: "var(--oa-editor-size, 14px)", color: "var(--oa-text-primary)" },
      ".cm-scroller": { fontFamily: "var(--oa-font-mono, ui-monospace, monospace)", lineHeight: "1.6" },
      ".cm-content": { caretColor: "var(--oa-accent)" },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--oa-accent)" },
      ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--oa-text-secondary)" },
      ".cm-activeLine": { backgroundColor: "var(--oa-hover)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--oa-hover)" },
      "&.cm-focused": { outline: "none" },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: dark ? "rgba(99,102,241,0.35)" : "rgba(99,102,241,0.25)" },
      ".cm-panels": { backgroundColor: "var(--oa-bg-elevated)", color: "var(--oa-text-primary)", borderColor: "var(--oa-border)" },
      ".cm-panels input, .cm-panels button": { fontSize: "12px" },
      ".cm-panels input[type=text], .cm-panels .cm-textfield": { background: "var(--oa-sunken)", border: "1px solid var(--oa-border)", borderRadius: "6px", padding: "2px 6px", color: "inherit" },
      ".cm-panels button": { background: "var(--oa-hover)", border: "1px solid var(--oa-border)", borderRadius: "6px", padding: "1px 8px", color: "inherit", backgroundImage: "none" },
      ".cm-searchMatch": { backgroundColor: "rgba(250,204,21,0.3)" },
      ".cm-searchMatch-selected": { backgroundColor: "rgba(99,102,241,0.5)" },
      ".cm-tooltip": { backgroundColor: "var(--oa-bg-elevated)", color: "var(--oa-text-primary)", border: "1px solid var(--oa-border)", borderRadius: "8px" },
    }, { dark })
  );
}
/** CodeMirror theme extension for the OS theme mode (dark = One Dark, light = default light highlight). */
export function themeFor(mode: "dark" | "light"): Extension {
  return mode === "dark" ? [oneDark, glass(true)] : [EditorView.theme({}, { dark: false }), glass(false)];
}

export function baseExtensions(opts: { path: string; wrap: boolean; readOnly: boolean; onUpdate: Extension; onSave: () => void; mode?: "dark" | "light" }): Extension[] {
  const lang = languageFor(opts.path).ext();
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    keymap.of([
      { key: "Mod-s", preventDefault: true, run: () => { opts.onSave(); return true; } },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    themeCompartment.of(themeFor(opts.mode ?? "dark")),
    ...(lang ? [lang] : []),
    wrapCompartment.of(opts.wrap ? EditorView.lineWrapping : []),
    readOnlyCompartment.of(EditorState.readOnly.of(opts.readOnly)),
    opts.onUpdate,
  ];
}
