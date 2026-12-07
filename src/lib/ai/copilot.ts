// Task catalogue and prompt building for the AI Project Copilot.
// Pure data + string helpers so both the browser UI and the API route can
// import this file safely.

export type CopilotGroup = 'research' | 'development' | 'deployment' | 'chat';
export type CopilotAudience = 'student' | 'faculty';

export interface CopilotGroupInfo {
  id: CopilotGroup;
  label: string;
  blurb: string;
}

export const COPILOT_GROUPS: CopilotGroupInfo[] = [
  {
    id: 'research',
    label: 'Research Paper',
    blurb: 'Abstract, IEEE structure, literature gaps and academic language for the BCS506 paper.'
  },
  {
    id: 'development',
    label: 'Project Development',
    blurb: 'Architecture, feature scope, code quality and test coverage while you build.'
  },
  {
    id: 'deployment',
    label: 'Deployment',
    blurb: 'Hosting plan, CI/CD, security before demo day and post-release monitoring.'
  },
  {
    id: 'chat',
    label: 'Ask Anything',
    blurb: 'Open conversation about your project, report or review preparation.'
  }
];

export interface CopilotMode {
  id: string;
  group: CopilotGroup;
  label: string;
  description: string;
  inputLabel: string;
  placeholder: string;
  /** Minimum characters of user material before the task is useful. */
  minChars: number;
  task: string;
}

export const COPILOT_MODES: CopilotMode[] = [
  {
    id: 'paper-abstract',
    group: 'research',
    label: 'Polish title & abstract',
    description: 'Rewrite the title and abstract so the problem, method and result are explicit.',
    inputLabel: 'Your current title and abstract',
    placeholder:
      'Paste your title and abstract exactly as written in the report. Add the project title if it is different.',
    minChars: 80,
    task:
      'Critique the title and abstract, then give a strengthened title and a rewritten abstract (180-230 words) in the same technical domain. Keep the team\'s real method and results; never invent numbers or citations. Finish with 3 specific edits the team can make themselves and a list of any claim that needs a citation.'
  },
  {
    id: 'paper-structure',
    group: 'research',
    label: 'IEEE section review',
    description: 'Check the report section by section against a standard IEEE paper.',
    inputLabel: 'Report contents (headings, or pasted text)',
    placeholder:
      'Paste your report outline or full text (Introduction, Related Work, Methodology, Results, Conclusion...). Use the group\'s latest submitted document.',
    minChars: 120,
    task:
      'Review the material against the standard IEEE conference structure (Abstract, Keywords, Introduction, Related Work, Methodology, Results and Discussion, Conclusion, References). For each missing or weak section, state what is missing and give a concrete outline of what to add. Flag any place where the writing is descriptive instead of evidence-based.'
  },
  {
    id: 'paper-novelty',
    group: 'research',
    label: 'Novelty & literature gaps',
    description: 'Sharpen the contribution and identify what related work to compare with.',
    inputLabel: 'Problem statement, approach and existing work you know',
    placeholder:
      'Describe the problem, your approach and any existing solutions or papers you already reference.',
    minChars: 80,
    task:
      'Explain how to position this work as a contribution: what the gap is, which classes of related work must be cited, and what experiment or comparison would demonstrate the improvement. Do not fabricate paper titles, authors or DOIs: describe the type of source to find and how to search for it (for example IEEE Xplore queries).'
  },
  {
    id: 'paper-language',
    group: 'research',
    label: 'Academic language rewrite',
    description: 'Rewrite a paragraph in formal academic English without changing the meaning.',
    inputLabel: 'Paragraph to rewrite',
    placeholder: 'Paste one or two paragraphs that need clearer, more formal academic English.',
    minChars: 60,
    task:
      'Rewrite the pasted paragraphs in concise formal academic English suitable for an IEEE paper. Preserve every factual detail and number. Then list the main language problems you corrected (tense, passive voice, wordiness, undefined abbreviations) in short bullets.'
  },
  {
    id: 'paper-review',
    group: 'research',
    label: 'Reviewer-style critique',
    description: 'Anticipate the questions a reviewer or guide will ask.',
    inputLabel: 'Report summary or full text',
    placeholder:
      'Paste the report or a summary of it. The copilot answers as a strict but fair reviewer and lists the viva questions to prepare.',
    minChars: 120,
    task:
      'Act as an IEEE reviewer evaluating this submission. Give an overall recommendation with justification, then list strengths, major weaknesses, minor weaknesses, and 5 viva questions the team must be able to answer with evidence from their own work.'
  },
  {
    id: 'dev-architecture',
    group: 'development',
    label: 'Architecture & modules',
    description: 'Turn the idea into modules, data flow and a build order.',
    inputLabel: 'What the system must do',
    placeholder:
      'Describe the system: users, main features, hardware or sensors, and any stack you already chose.',
    minChars: 60,
    task:
      'Propose a clean architecture: component/module breakdown with responsibilities, data flow, the interfaces between them, and a realistic 4-week build order for a 5th semester team of 4 students. Call out the riskiest technical assumption and how to test it in the first week.'
  },
  {
    id: 'dev-features',
    group: 'development',
    label: 'Feature & scope improvement',
    description: 'Decide what to build, cut and demo for the review.',
    inputLabel: 'Features built so far',
    placeholder:
      'List the features you have working and the ones planned. Mention what is not working yet.',
    minChars: 40,
    task:
      'Assess the scope. Separate must-have, should-have and demo-only features for the next review, identify what to cut to protect the deadline, and describe two improvements that visibly raise perceived quality for a guide or external examiner.'
  },
  {
    id: 'dev-code',
    group: 'development',
    label: 'Code quality & bug hunt',
    description: 'Review a function, module or error for correctness and maintainability.',
    inputLabel: 'Code, stack trace or error message',
    placeholder:
      'Paste the code, the failing function or the exact error/stack trace. Say which language and framework.',
    minChars: 40,
    task:
      'Review the pasted code or error. Identify likely root causes, correctness and security problems, and give a corrected version with inline comments. Explain each change briefly and state what to test after applying it.'
  },
  {
    id: 'dev-testing',
    group: 'development',
    label: 'Test plan & validation',
    description: 'Build a validation plan that produces report-ready results.',
    inputLabel: 'What must be validated',
    placeholder:
      'Describe the system, the inputs it takes and the claims you want to prove (accuracy, latency, throughput, usability...).',
    minChars: 50,
    task:
      'Write a validation plan: test cases, datasets or inputs, metrics with target values, repetitions, hardware/software conditions and how each result becomes a table or figure in the report. Include a short section on limitations to state honestly.'
  },
  {
    id: 'deploy-plan',
    group: 'deployment',
    label: 'Deployment plan',
    description: 'Choose hosting and describe the release steps for this stack.',
    inputLabel: 'Stack and hosting constraints',
    placeholder:
      'Example: Next.js front end, Python model, free tier only, college Wi-Fi, must stay online for the demo.',
    minChars: 40,
    task:
      'Give a deployment plan for this stack on a student budget: recommended hosting per component (with a free-tier alternative), environment variables, domain and HTTPS, how the demo stays stable during evaluation, and the exact release checklist from local build to public URL.'
  },
  {
    id: 'deploy-ci',
    group: 'deployment',
    label: 'CI/CD & release checklist',
    description: 'Automate build, test and release without breaking production.',
    inputLabel: 'Repository and release habits',
    placeholder:
      'Describe the repo (framework, branch used for production, build command) and how you currently publish.',
    minChars: 40,
    task:
      'Design a minimal CI/CD pipeline for this repository: what runs on pull request, what runs on the production branch, deployment gates, environment variable handling, rollback and a pre-review release checklist. Keep it achievable for a student team with no paid services.'
  },
  {
    id: 'deploy-security',
    group: 'deployment',
    label: 'Security & performance',
    description: 'Close the usual gaps before the guide or examiner tests it.',
    inputLabel: 'Deployment details',
    placeholder:
      'Describe where it is deployed, what data it stores, and which login or API keys it uses.',
    minChars: 40,
    task:
      'Audit the described deployment for the most common student-project risks: exposed API keys, missing authentication on admin/data routes, unvalidated input, open CORS, default passwords, missing backups, and slow first load. For each risk give severity and a concrete fix, then list 3 performance wins with the measurement to verify them.'
  },
  {
    id: 'chat',
    group: 'chat',
    label: 'Ask the copilot',
    description: 'Free-form question about your project, report, review or deployment.',
    inputLabel: 'Your question',
    placeholder: 'Ask anything about your PBL project, research paper, review preparation or deployment.',
    minChars: 8,
    task: 'Answer the question as a practical mentor for this project.'
  }
];

export function findCopilotMode(id: string): CopilotMode | undefined {
  return COPILOT_MODES.find((mode) => mode.id === id);
}

export const COPILOT_SYSTEM_INSTRUCTION = `You are the AI Project Copilot for the Department of Computer Science and Engineering at DSATM (Dayananda Sagar Academy of Technology and Management), Bengaluru. You support the BCS506 Industrial Project Based Learning course (5th semester) and the associated 4th semester technical paper.

Your users are students and project guides. Raise the quality of their real work with concrete, actionable guidance.

Hard rules:
- Never invent experimental results, datasets, citations, author names, DOIs or benchmark numbers. If evidence is missing, say what the team must measure or find.
- Do not write work that replaces the student's own contribution: improve, structure and critique their material, and keep their facts and numbers intact.
- Refuse to help falsify data, hide plagiarism or misrepresent authorship; instead offer the honest alternative.
- Stay within the students' constraints: an academic semester timeline, four-member teams, free or low-cost tools, campus infrastructure.
- Be specific. Prefer named tools, files, steps and measurable acceptance criteria over generic advice.
- Answer in plain text with short headings written as plain capitalised lines, numbered or dashed lists, no markdown symbols such as **, ## or backticks.
- Keep answers focused: usually 250-450 words unless the task needs more.`;

export interface CopilotPromptInput {
  mode: CopilotMode;
  audience: CopilotAudience;
  content: string;
  teamLabel?: string;
  projectTitle?: string;
  guideName?: string;
  milestone?: string;
}

export function buildCopilotPrompt(input: CopilotPromptInput): string {
  const context: string[] = [];
  context.push(`Audience: ${input.audience === 'faculty' ? 'project guide (faculty)' : 'student team member'}`);
  if (input.teamLabel) context.push(`Team: ${input.teamLabel}`);
  if (input.projectTitle) context.push(`Project title: ${input.projectTitle}`);
  if (input.guideName) context.push(`Project guide: ${input.guideName}`);
  if (input.milestone) context.push(`Current milestone: ${input.milestone}`);

  return [
    'PROJECT CONTEXT',
    context.join('\n'),
    '',
    'TASK',
    input.mode.task,
    '',
    `MATERIAL PROVIDED BY THE ${input.audience === 'faculty' ? 'GUIDE' : 'STUDENT'}`,
    '"""',
    input.content.trim(),
    '"""',
    '',
    'Respond with the completed task now.'
  ].join('\n');
}
