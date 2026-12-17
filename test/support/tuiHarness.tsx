import { createRequire } from 'node:module';
import React from 'react';
import type { TestRendererSetup } from '@opentui/core/testing';
import { BtwDialog } from '../../src/ui/components/BtwDialog.js';
import { Header } from '../../src/ui/components/Chrome.js';
import { ReportDialog } from '../../src/ui/components/ReportDialog.js';
import { SessionTabs } from '../../src/ui/components/SessionTabs.js';
import { ThemeProvider } from '../../src/ui/components/ThemeProvider.js';
import { Toast } from '../../src/ui/components/Toast.js';
import { UpgradeDialog } from '../../src/ui/components/UpgradeDialog.js';
import { storyState, type TuiStory } from '../../src/ui/stories.js';

const requireModule = createRequire(import.meta.url);

/** OpenTUI's native renderer needs Node 26+ FFI (or Bun) at runtime. */
export function nativeTuiAvailable(): boolean {
  const versions = process.versions as Record<string, string | undefined>;
  if (typeof versions.bun === 'string') return true;
  const [major, minor] = (versions.node ?? '').split('.').map(Number);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return false;
  if (!(major! > 26 || (major === 26 && minor! >= 4))) return false;
  try {
    // Node 26.4-26.8 gate node:ffi behind --experimental-ffi, and some builds
    // omit it entirely. Probe the module instead of trusting the version alone.
    requireModule('node:ffi');
    return true;
  } catch {
    return false;
  }
}

function storyComponent(story: TuiStory): React.ReactNode {
  const state = storyState(story);
  const width = story.viewport?.width ?? 80;
  const height = story.viewport?.height ?? 24;
  const noop = (): void => {};
  switch (story.surface) {
    case 'header':
      return React.createElement(Header, { width, server: state.serverStatus });
    case 'report':
      return React.createElement(ReportDialog, {
        report: state.report!,
        width,
        height,
        onScroll: noop,
        onClose: noop,
        onCopy: noop,
      });
    case 'btw':
      return React.createElement(BtwDialog, {
        btw: state.btw!,
        width,
        height,
        onScroll: noop,
        onClose: noop,
        onCopy: noop,
      });
    case 'upgrade':
      return React.createElement(UpgradeDialog, {
        dialog: state.upgradeDialog!,
        width,
        height,
        onInstall: noop,
        onCancel: noop,
        onClose: noop,
        onScroll: noop,
      });
    case 'tabs':
      return React.createElement(SessionTabs, {
        tabs: state.sessionTabs,
        activeId: state.sessionId,
        width,
        onSelect: noop,
        onNew: noop,
        onHide: noop,
      });
    case 'toast':
      return React.createElement(Toast, {
        toast: state.toast!,
        maxWidth: Math.max(12, width - 4),
      });
    default:
      throw new Error(`story "${story.id}" has no native surface`);
  }
}

/** Render one fixture story through the real production component. */
export async function renderTuiStory(story: TuiStory): Promise<TestRendererSetup> {
  const { testRender } = await import('@opentui/react/test-utils');
  const state = storyState(story);
  const width = story.viewport?.width ?? 80;
  const height = story.viewport?.height ?? 24;
  const element = React.createElement(
    ThemeProvider,
    { theme: state.themeId },
    storyComponent(story),
  );
  const setup = await testRender(element, { width, height });
  await setup.renderOnce();
  return setup;
}
