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
import { ToastStack } from '../components/layout/ToastStack';
import { ServerWorkspace } from '../components/server/ServerWorkspace';
import { AppSettingsView } from '../components/settings/AppSettingsView';
import { AnimatedCheckmark } from '../components/ui/AnimatedCheckmark';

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
});
