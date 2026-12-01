// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const desktop = (file: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../desktop/src-tauri/${file}`, import.meta.url)),
      'utf8',
    ),
  );
const conf = desktop('tauri.conf.json');
const capability = desktop('capabilities/default.json');
const main = conf.app.windows.find((w: { label: string }) => w.label === 'main');

describe('desktop shell config', () => {
  it('leaves HTML5 drag and drop to the page (palette drag onto the canvas)', () => {
    // Tauri's file-drop handler replaces WebView2's drag handling on Windows, which breaks
    // dragging icons from the palette onto the canvas.
    expect(main.dragDropEnabled).toBe(false);
  });

  it('opens at a size that fits common laptop screens', () => {
    expect(main.width).toBeLessThanOrEqual(1280);
    expect(main.height).toBeLessThanOrEqual(760);
  });

  it('opens associated files at launch: the shell needs events for the open-files message', () => {
    // Double-clicked .mmd files reach the page through the `launch_files` command and, on macOS,
    // the `open-files` event (src-tauri/src/lib.rs). App commands need no permission entry, but
    // listening to events does (core:default includes core:event:default).
    const assoc = conf.bundle.fileAssociations.flatMap((a: { ext: string[] }) => a.ext);
    expect(assoc).toEqual(expect.arrayContaining(['mmd', 'mermaid']));
    expect(capability.windows).toContain('main');
    expect(capability.permissions).toContain('core:default');
  });

  it('keeps the strict content security policy', () => {
    expect(conf.app.security.csp).toContain("script-src 'self'");
    expect(conf.app.security.csp).not.toMatch(/script-src[^;]*unsafe/);
  });
});
