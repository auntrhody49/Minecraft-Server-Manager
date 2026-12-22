import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createDefaultBackupSettings,
  createDefaultUiConfig,
  type ServerProfile,
  type ServerRuntimeState,
  type ServerTabId,
} from '@msm/shared';
import { ServerHub } from '../components/hub/ServerHub';
import { ServerAvatar } from '../components/layout/ServerAvatar';
import { ToastStack } from '../components/layout/ToastStack';
import { ServerWorkspace } from '../components/server/ServerWorkspace';
import { AppSettingsView } from '../components/settings/AppSettingsView';
import { AnimatedCheckmark } from '../components/ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../components/ui/UnsavedChangesBar';
import { useAppStore } from '../stores/useAppStore';

describe('Renderer UI views smoke tests', () => {
  const sampleServer: ServerProfile = {
    id: 'srv-smoke-1',
    name: 'SampleModpack',
    path: 'C:\\SampleModpack',
    loader: 'forge',
    mcVersion: '1.20.1',
    displayAddress: 'play.example.com:25565',
    autoStartOnBoot: false,
    autoRestartOnCrash: false,
    launch: {
      mode: 'java-direct',
      javaPath: 'C:\\Program Files\\Zulu\\zulu-17\\bin\\java.exe',
      maxRamMb: 8192,
      jvmArgs: [],
      useJvmArgsFile: true,
      forgeArgsFile: 'libraries/net/minecraftforge/forge/1.20.1-47.4.29/win_args.txt',
      extraProgramArgs: ['nogui'],
      gracefulStopTimeoutSec: 60,
    },
    backupSettings: createDefaultBackupSettings(),
    ui: createDefaultUiConfig('forge', 'SampleModpack'),
    createdAt: new Date().toISOString(),
  };

  const sampleState: ServerRuntimeState = {
    serverId: 'srv-smoke-1',
    status: 'stopped',
    uptimeSec: 0,
    cpuPercent: 0,
    memoryMb: 0,
    maxMemoryMb: 8192,
    onlinePlayers: [],
    maxPlayers: 20,
    port: 25565,
    portConflicts: [],
    metricsHistory: [],
  };

  const tabs: ServerTabId[] = [
    'dashboard',
    'console',
    'config',
    'players',
    'mods',
    'files',
    'backups',
    'schedules',
    'sharing',
    'customize',
  ];

  for (const tab of tabs) {
    it(`renders ServerWorkspace tab "${tab}" cleanly without throwing`, () => {
      const html = renderToString(
        React.createElement(ServerWorkspace, {
          server: sampleServer,
          state: sampleState,
          activeTab: tab,
          onTabChange: () => {},
        }),
      );
      expect(html).toContain('SampleModpack');
      expect(html.length).toBeGreaterThan(200);
    });
  }

  it('renders ServerHub, AppSettingsView, ToastStack, and AnimatedCheckmark cleanly', () => {
    expect(renderToString(React.createElement(ServerHub))).toContain('Server Hub');
    expect(renderToString(React.createElement(AppSettingsView)).length).toBeGreaterThan(20);
    expect(renderToString(React.createElement(AnimatedCheckmark))).toContain('<svg');
    expect(typeof renderToString(React.createElement(ToastStack))).toBe('string');
  });

  it('renders RCON category tab without trailing comma', () => {
    const html = renderToString(
      React.createElement(ServerWorkspace, {
        server: sampleServer,
        state: sampleState,
        activeTab: 'config',
        onTabChange: () => {},
      }),
    );
    expect(html).toContain('>RCON<');
    expect(html).not.toContain('RCON,');
  });

  it('applies circle shape and zoom framing to custom ServerAvatar images', () => {
    const html = renderToString(
      React.createElement(ServerAvatar, {
        name: 'TreeServer',
        size: 'xl',
        ui: {
          ...sampleServer.ui,
          iconType: 'image',
          iconImage: 'tree.png',
          iconShape: 'circle',
          iconZoom: 1.24,
          iconPositionX: 48,
          iconPositionY: 52,
        },
      }),
    );
    expect(html).toContain('rounded-full');
    expect(html).toContain('scale(1.24)');
    expect(html).toContain('48% 52%');
  });

  it('renders floating UnsavedChangesBar with Revert and Save actions and guards navigation while dirty', () => {
    expect(
      renderToString(
        React.createElement(UnsavedChangesBar, {
          dirty: false,
          onSave: () => {},
          onRevert: () => {},
          syncStoreDirty: false,
        }),
      ),
    ).toBe('');

    const html = renderToString(
      React.createElement(UnsavedChangesBar, {
        dirty: true,
        onSave: () => {},
        onRevert: () => {},
        syncStoreDirty: false,
      }),
    );
    expect(html).toContain('Revert');
    expect(html).toContain('Save Changes');
    expect(html).toContain('Ctrl+S');

    // Verify store-level navigation guard blocks leaving and increments shake counter
    const store = useAppStore.getState();
    store.setActiveView({ kind: 'hub' }, true);
    const seqBefore = useAppStore.getState().unsavedShakeSeq;
    store.setHasUnsavedChanges(true);
    store.setActiveView({ kind: 'settings' });
    expect(useAppStore.getState().activeView.kind).toBe('hub');
    expect(useAppStore.getState().unsavedShakeSeq).toBe(seqBefore + 1);

    // Clearing dirty flag allows navigation again
    store.setHasUnsavedChanges(false);
    store.setActiveView({ kind: 'settings' });
    expect(useAppStore.getState().activeView.kind).toBe('settings');
    store.setActiveView({ kind: 'hub' }, true);
  });
});
