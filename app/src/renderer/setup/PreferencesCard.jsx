import React from 'react';
import sharing from '../../shared/sharing.cjs';
import { Field, Segmented, TextInput, Toggle } from './steps/controls.jsx';

// shared/preferences.cjs owns the defaults and what each setting does. Shown
// in the setup wizard's Defaults step and in the app menu's Preferences.
export function PreferencesCard({ prefs = {}, setPref, note }) {
  return (
    <div className="setup-card setup-preferences">
      {/* A note means the wizard, where the card stands among others and needs its own title. */}
      {note ? <h2 className="setup-card-title">Preferences</h2> : null}
      {note ? <p className="setup-note-fine">{note}</p> : null}
      <Field label="First command for new sessions" hint="Enter one command name. Leave blank to hide Catch up first.">
        <TextInput name="firstCommand" value={prefs.firstCommand} onChange={firstCommand => setPref({ firstCommand })} />
      </Field>
      <Toggle
        name="claudeTerminalInput"
        checked={!prefs.claudeTerminalInput}
        onChange={(value) => setPref({ claudeTerminalInput: !value })}
        label="Send directly to Claude"
        description="New and resumed sessions receive messages directly when possible. Harbor uses the terminal when needed. Turn this off to always use the terminal."
      />
      <Toggle
        name="claudeAutoMode"
        checked={prefs.claudeAutoMode}
        onChange={(value) => setPref({ claudeAutoMode: value })}
        label="Start Claude sessions in auto mode"
        description="New and resumed Claude sessions start in auto mode instead of bypass, with bypass one Shift+Tab away. A model without auto mode starts in manual."
      />
      <Toggle
        name="resumeKeepsMode"
        checked={prefs.resumeKeepsMode}
        onChange={(value) => setPref({ resumeKeepsMode: value })}
        label="Resume Claude sessions in the mode they were left in"
        description="A session left in plan, manual, accept edits or auto comes back in that mode, also when it wakes from sleep or moves to another plan. Off, every resume starts in the mode above."
      />
      <Toggle
        name="codexAutoMode"
        checked={prefs.codexAutoMode}
        onChange={(value) => setPref({ codexAutoMode: value })}
        label="Start Codex sessions in auto"
        description="New Codex sessions run with --approve-for-me (automatic approval review in a workspace-write sandbox) instead of full access. A resumed session keeps the mode it ran in."
      />
      <Toggle
        name="geminiAutoMode"
        checked={prefs.geminiAutoMode}
        onChange={(value) => setPref({ geminiAutoMode: value })}
        label="Start Gemini sessions in auto"
        description="New Gemini sessions run with --mode auto (their own folder, commands in a sandbox, a question before anything risky) instead of full access. A resumed session keeps the mode it ran in."
      />
      <Toggle
        name="turnCards"
        checked={prefs.turnCards}
        onChange={(value) => setPref({ turnCards: value })}
        label="Show a task checklist and an edited-files card"
        description="Claude and Gemini show the files edited in each turn. A recorded task list stays current on one card. In a long conversation only the recent part has them. Windows you open next follow this."
      />
      <Toggle
        name="promptSuggestions"
        checked={prefs.promptSuggestions}
        onChange={(value) => setPref({ promptSuggestions: value })}
        label="Always show prompt suggestions"
        description="Claude sessions get CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1, so the command bar offers a suggestion on Tab. Each suggestion is an extra model request per turn. A value already in Harbor's environment wins."
      />
      <Toggle
        name="notifications"
        checked={prefs.notifications}
        onChange={(value) => setPref({ notifications: value })}
        label="Notify me when a session finishes or needs me"
        description="Get a desktop notification when a Claude or Gemini session finishes or needs an answer while you are away. Codex also notifies you while its window is open. Click to open the window or use its bell to mute it."
      />
      <Field label="Hide contents" hint="F8 hides other windows, then all windows, then shows everything.">
        <Segmented name="Hide contents" options={sharing.choices} value={prefs.hideContents || 'off'} onChange={(hideContents) => setPref({ hideContents })} />
      </Field>
      <Toggle name="contentProtection" checked={prefs.contentProtection}
        onChange={(contentProtection) => setPref({ contentProtection })}
        label="Leave Harbor out of screen shares"
        description="Screenshots of Harbor also come out empty while this is on." />
      <Field label="Theme" hint="Reading: a brighter neutral palette, system fonts, and larger, looser conversation text.">
        <Segmented
          name="Theme"
          options={[{ value: 'default', label: 'Slate' }, { value: 'reading', label: 'Reading' }]}
          value={prefs.theme || 'default'}
          onChange={(value) => setPref({ theme: value })}
        />
      </Field>
      <Toggle
        name="usageDebugLog"
        checked={prefs.usageDebugLog}
        onChange={(value) => setPref({ usageDebugLog: value })}
        label="Usage debug log"
        description="Each Claude usage fetch and unavailable answer is appended to usage-debug.log in Harbor's cache folder (256 KB, one rotation), for diagnosing a meter that reads unavailable. It starts the next time Harbor starts."
      />
    </div>
  );
}
