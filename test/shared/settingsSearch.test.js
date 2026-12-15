'use strict';

const {
  matchSettingsSections,
  sectionMatchesQuery,
  SETTINGS_SECTION_INDEX
} = require('../../src/shared/settingsSearch');

describe('settingsSearch', () => {
  test('empty query shows all sections', () => {
    expect(matchSettingsSections('')).toEqual({ sectionIds: null, revealAdvanced: false });
    expect(matchSettingsSections('   ')).toEqual({ sectionIds: null, revealAdvanced: false });
  });

  test('matches contiguous phrase in keywords', () => {
    // Graph retrieval shapes search and chat answers, so it sits with the AI settings.
    const { sectionIds } = matchSettingsSections('knowledge graph');
    expect(sectionIds.has('settings-ai')).toBe(true);
    expect(sectionIds.has('settings-performance')).toBe(false);
  });

  // Settings that decide where files go sit together under Organizing;
  // Performance keeps only what changes speed and resource use.
  test('organizing settings are found under Organizing, not Performance', () => {
    for (const query of ['auto organize', 'exclusion rules', 'naming convention']) {
      const { sectionIds } = matchSettingsSections(query);
      expect(sectionIds.has('settings-organizing')).toBe(true);
      expect(sectionIds.has('settings-performance')).toBe(false);
      expect(sectionIds.has('settings-defaults')).toBe(false);
    }
    expect(matchSettingsSections('background mode').sectionIds.has('settings-performance')).toBe(
      true
    );
    expect(matchSettingsSections('concurrency').sectionIds.has('settings-performance')).toBe(true);
  });

  test('finds "Reanalyze all" under AI Configuration', () => {
    const { sectionIds, revealAdvanced } = matchSettingsSections('reanalyze');
    expect(sectionIds.has('settings-ai')).toBe(true);
    expect(revealAdvanced).toBe(true);
  });

  test('matches multi-word queries via token AND (stop words ignored)', () => {
    const { sectionIds, revealAdvanced } = matchSettingsSections('chat with documents');
    expect(sectionIds.has('settings-ai')).toBe(true);
    expect(revealAdvanced).toBe(true);
  });

  test('finds chat persona from conversational synonyms', () => {
    const entry = SETTINGS_SECTION_INDEX.find((s) => s.title === 'Chat persona');
    expect(sectionMatchesQuery(entry, 'knowledge os')).toBe(true);
    expect(sectionMatchesQuery(entry, 'semantic search')).toBe(true);
  });

  test('finds AI provider from openai query', () => {
    const { sectionIds } = matchSettingsSections('openai api key');
    expect(sectionIds.has('settings-ai-provider')).toBe(true);
  });

  // What leaves the computer sits with the provider it goes to, in both modes.
  test('finds the video keyframe and image switches under AI Provider', () => {
    for (const query of ['video keyframes', 'images', 'send images to cloud']) {
      const { sectionIds, revealAdvanced } = matchSettingsSections(query);
      expect(sectionIds.has('settings-ai-provider')).toBe(true);
      expect(sectionIds.has('settings-performance')).toBe(false);
      expect(revealAdvanced).toBe(false);
    }
    const entry = SETTINGS_SECTION_INDEX.find((s) => s.title === 'Sent to cloud AI');
    expect(sectionMatchesQuery(entry, 'caption')).toBe(true);
    expect(sectionMatchesQuery(entry, 'describe video')).toBe(true);
    expect(sectionMatchesQuery(entry, 'photos')).toBe(true);
  });

  test('finds the Show live activity switch under Diagnostics', () => {
    const { sectionIds, revealAdvanced } = matchSettingsSections('live activity');
    expect(sectionIds.has('settings-diagnostics')).toBe(true);
    expect(revealAdvanced).toBe(true);
    const entry = SETTINGS_SECTION_INDEX.find((s) => s.title === 'Live activity');
    expect(sectionMatchesQuery(entry, 'real time log')).toBe(true);
    expect(sectionMatchesQuery(entry, 'what is the app doing')).toBe(true);
    expect(sectionMatchesQuery(entry, 'ctrl+shift+l')).toBe(true);
    expect(sectionMatchesQuery(entry, 'cmd+shift+l')).toBe(true);
  });

  test('returns empty set for nonsense query', () => {
    const { sectionIds } = matchSettingsSections('xyzzy plugh');
    expect(sectionIds.size).toBe(0);
  });

  test('flags advanced-only matches for temporary reveal', () => {
    const { revealAdvanced } = matchSettingsSections('embedding rebuild');
    expect(revealAdvanced).toBe(true);
  });
});
