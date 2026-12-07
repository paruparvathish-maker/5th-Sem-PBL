'use client';

import React, { useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { store } from '@/lib/data/store';
import {
  COPILOT_GROUPS,
  COPILOT_MODES,
  type CopilotAudience,
  type CopilotGroup,
  type CopilotMode
} from '@/lib/ai/copilot';
import {
  AlertCircle,
  BookOpen,
  Check,
  Code2,
  Copy,
  Loader2,
  MessageSquare,
  Rocket,
  Send,
  ShieldCheck,
  Sparkles,
  Users
} from 'lucide-react';

type ChatTurn = { role: 'user' | 'model'; text: string };

const GROUP_ICONS: Record<CopilotGroup, React.ComponentType<{ className?: string }>> = {
  research: BookOpen,
  development: Code2,
  deployment: Rocket,
  chat: MessageSquare
};

export function ProjectCopilot({ audience }: { audience: CopilotAudience }) {
  const { user } = useAuth();

  const [group, setGroup] = useState<CopilotGroup>('research');
  const [modeId, setModeId] = useState<string>('paper-abstract');
  const [content, setContent] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<ChatTurn[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('');

  const teams = useMemo(() => {
    if (!user) return [];
    if (user.role === 'student') {
      const team = store.getTeamByStudentId(user.id);
      return team ? [team] : [];
    }
    return store.getTeamsByGuideId(user.id || user.email || user.name);
  }, [user]);

  const selectedTeam = useMemo(
    () => teams.find((team) => team.id === selectedTeamId) || teams[0],
    [teams, selectedTeamId]
  );

  const modes = COPILOT_MODES.filter((mode) => mode.group === group);
  const mode: CopilotMode = modes.find((item) => item.id === modeId) || modes[0];

  const chooseGroup = (nextGroup: CopilotGroup) => {
    setGroup(nextGroup);
    setModeId(COPILOT_MODES.find((item) => item.group === nextGroup)?.id || 'chat');
    setAnswer('');
    setError('');
    setHistory([]);
  };

  const chooseMode = (nextMode: CopilotMode) => {
    setModeId(nextMode.id);
    setAnswer('');
    setError('');
    setHistory([]);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const material = content.trim();
    if (loading) return;
    if (material.length < mode.minChars) {
      setError(
        `Add at least ${mode.minChars - material.length} more character${mode.minChars - material.length === 1 ? '' : 's'} for this task (${mode.minChars} minimum).`
      );
      return;
    }

    setLoading(true);
    setError('');
    setAnswer('');
    setCopied(false);

    try {
      const response = await fetch('/api/ai/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: mode.id,
          audience,
          content: material,
          history: mode.id === 'chat' ? history : [],
          teamLabel: selectedTeam
            ? `Section ${selectedTeam.section} • Group ${selectedTeam.teamNumber}`
            : undefined,
          projectTitle: selectedTeam?.projectTitle,
          guideName: selectedTeam?.guideName
        })
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data?.error || 'The AI Project Copilot could not complete this request. Please try again.');
        return;
      }

      setAnswer(String(data.answer || '').trim());
      if (mode.id === 'chat') {
        setHistory((previous) => [...previous, { role: 'user', text: material }, { role: 'model', text: String(data.answer || '') }]);
        setContent('');
      }
    } catch {
      setError('Could not reach the AI service. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  const copyAnswer = async () => {
    try {
      await navigator.clipboard.writeText(answer);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (!user) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-indigo-950 via-purple-900 to-slate-900 text-white p-6 md:p-8 rounded-2xl shadow-xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-purple-500/20 text-purple-200 text-[11px] font-bold border border-purple-500/30">
              <Sparkles className="h-3 w-3" />
              <span>Powered by Google Gemini</span>
            </div>
            <h1 className="text-2xl font-extrabold mt-2">AI Project Copilot</h1>
            <p className="text-xs text-purple-200 mt-2 max-w-2xl leading-relaxed">
              {audience === 'faculty'
                ? 'Review student papers and project plans faster: get a section-level critique, reviewer-style questions and deployment risks you can discuss in the next guide meeting.'
                : 'Raise the quality of your research paper, strengthen your build and prepare a clean deployment — with guidance you still write yourself.'}
            </p>
          </div>

          <div className="shrink-0 bg-white/10 border border-white/20 rounded-xl px-4 py-3 text-xs">
            <div className="flex items-center gap-2 font-bold text-white">
              <Users className="h-3.5 w-3.5 text-indigo-300" />
              <span>{selectedTeam ? `Section ${selectedTeam.section} • Group ${selectedTeam.teamNumber}` : 'No team assigned'}</span>
            </div>
            <p className="text-[11px] text-purple-200 mt-1 max-w-[220px] truncate">
              {selectedTeam?.projectTitle || 'Context is added automatically when a team exists'}
            </p>
          </div>
        </div>
      </div>

      {/* Team switcher for guides with several groups */}
      {teams.length > 1 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">Project context</label>
          <select
            value={selectedTeam?.id || ''}
            onChange={(event) => setSelectedTeamId(event.target.value)}
            className="flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                Sec {team.section} • Group {team.teamNumber} — {team.projectTitle}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Group tabs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {COPILOT_GROUPS.map((item) => {
          const Icon = GROUP_ICONS[item.id];
          const active = item.id === group;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => chooseGroup(item.id)}
              className={`p-3 rounded-xl border text-left transition ${
                active
                  ? 'bg-indigo-600 border-indigo-600 text-white shadow-md shadow-indigo-600/25'
                  : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-white' : 'text-indigo-600'}`} />
              <span className="block text-xs font-extrabold mt-1.5">{item.label}</span>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Task list */}
        <div className="lg:col-span-1 space-y-2">
          <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            {COPILOT_GROUPS.find((item) => item.id === group)?.blurb}
          </p>
          {modes.map((item) => {
            const active = item.id === mode.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => chooseMode(item)}
                className={`w-full text-left p-3 rounded-xl border transition ${
                  active
                    ? 'bg-white border-indigo-500 ring-2 ring-indigo-100 shadow-sm'
                    : 'bg-white border-slate-200 hover:border-indigo-300'
                }`}
              >
                <p className="text-sm font-bold text-slate-800">{item.label}</p>
                <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">{item.description}</p>
              </button>
            );
          })}
        </div>

        {/* Input + answer */}
        <div className="lg:col-span-2 space-y-4">
          <form onSubmit={handleSubmit} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">{mode.inputLabel}</label>
              <span className="text-[10px] font-semibold text-slate-400">
                {content.trim().length < mode.minChars
                  ? `${content.trim().length}/${mode.minChars} characters needed`
                  : `${content.length} chars`}
              </span>
            </div>

            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              rows={group === 'chat' ? 3 : 9}
              placeholder={mode.placeholder}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
            />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                <span>Only the text you paste is sent to Gemini. Keys stay on the server.</span>
              </p>
              <button
                type="submit"
                disabled={loading || content.trim().length < mode.minChars}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold shadow-lg shadow-indigo-600/25 disabled:opacity-50 disabled:cursor-not-allowed transition shrink-0"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                <span>{loading ? 'Thinking…' : 'Generate guidance'}</span>
              </button>
            </div>

            {content.trim().length < mode.minChars && (
              <p className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                This task needs at least {mode.minChars} characters of your material. Add{' '}
                {mode.minChars - content.trim().length} more to enable the button.
              </p>
            )}
          </form>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-xs font-bold text-slate-500">
              Gemini is reviewing your material…
            </div>
          )}

          {answer && !loading && (
            <div className="bg-white rounded-2xl border border-indigo-200 shadow-sm overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 bg-slate-50">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-purple-600" />
                  <h3 className="text-sm font-bold text-slate-800">{mode.label}</h3>
                  <span className="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-purple-100 text-purple-800">
                    AI generated
                  </span>
                </div>
                <button
                  type="button"
                  onClick={copyAnswer}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-slate-600 border border-slate-200 bg-white hover:bg-slate-100"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>

              <div className="p-5">
                <p className="text-sm text-slate-700 whitespace-pre-line leading-relaxed">{answer}</p>
              </div>

              <div className="px-5 py-3 border-t border-slate-100 bg-amber-50/60 text-[11px] text-amber-800 font-semibold">
                Review this guidance before using it. Verify every claim against your own work; the department
                treats unverified AI content as the student&apos;s responsibility.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
