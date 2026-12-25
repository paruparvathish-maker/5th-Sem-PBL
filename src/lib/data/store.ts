import {
  UserProfile, Team, Deadline, Submission, Evaluation, GuideMeeting, NotificationItem, AuditLogItem, SectionCode, ResearchPaperStatus
} from '../types/pbl';
import { RAW_PDF_SEED, getGuideEmail, getGuidePhone, normalizeName } from './seed-dataset';
import { RAW_4TH_SEM_SEED } from './seed-dataset-4th';
import {
  withRequiredMilestones,
  buildFinalGuideMeeting,
  finalGuideMeetingId,
  GUIDE_MEETING_TITLE,
} from './milestones';
import { saveFileToIdb } from '../utils/idb-storage';
import { getIndustryExpertForTeam } from '../auth/roles';
import { DEFAULT_INDUSTRY_PASSWORD, isFifthSemIndustryAccount } from '../auth/default-credentials';
import { saveCloudSubmission, stripInlineTeamProof, submissionFileUrl } from './cloud-sync';
import { normalizeEvaluationLock } from './eval-lock';
import { encodeJsonBody } from '../utils/chunked-upload';

const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
};

export const DEFAULT_INDUSTRY_EXPERTS: UserProfile[] = [
  {
    id: 'industry-girish',
    email: 'girish.industry@dsatm.edu.in',
    name: 'Mr. Girish',
    role: 'admin',
    phone: '9986765626',
    password: '9986765626',
    isFirstLogin: false,
    createdAt: '2026-11-04T00:00:00.000Z'
  },
  {
    id: 'industry-raghu',
    email: 'raghu.industry@dsatm.edu.in',
    name: 'Mr. Raghu',
    role: 'admin',
    phone: '8123573747',
    password: '8123573747',
    isFirstLogin: false,
    createdAt: '2026-11-04T00:00:00.000Z'
  },
  {
    id: 'industry-rajashekhar',
    email: 'rajashekhar.industry@dsatm.edu.in',
    name: 'Mr. Raja Shekhar',
    role: 'admin',
    phone: '9964222260',
    password: 'student',
    isFirstLogin: false,
    createdAt: '2026-11-04T00:00:00.000Z'
  },
  {
    id: 'industry-manasa',
    email: 'manasa.industry@dsatm.edu.in',
    name: 'Ms. Manasa S',
    role: 'admin',
    phone: '9108932557',
    password: 'student',
    isFirstLogin: false,
    createdAt: '2026-11-04T00:00:00.000Z'
  },
  {
    id: 'industry-harshitha',
    email: 'harshitha.industry@dsatm.edu.in',
    name: 'Ms. Harshitha R',
    role: 'admin',
    phone: '9611172433',
    password: 'student',
    isFirstLogin: false,
    createdAt: '2026-11-04T00:00:00.000Z'
  }
];

/**
 * Keeps the seed credentials for a designated expert only while that account is
 * still untouched. Once the expert registers with their own name/email/password
 * (or the password is rotated) the stored profile wins, so signing up never
 * silently reverts their account back to the seeded placeholder.
 */
function mergeSeedIndustryExpert(existing: UserProfile, seed: UserProfile): UserProfile {
  const personalised = existing.isActivated === false || Boolean(existing.passwordUpdatedAt);
  if (personalised) {
    return { ...seed, ...existing, role: seed.role };
  }
  return { ...existing, ...seed };
}

const NANDINI_GUIDE_EMAIL = 'hodcse@dsatm.edu.in';

/**
 * Resolves the guide profile for a seeded team. The account of Dr. C Nandini
 * carries her leadership title ("Vice Principal & HOD"), so the plain seed name
 * never matches it. Her account owns her teams under the HOD CSE mail
 * hodcse@dsatm.edu.in.
 */
function findGuideProfile(profiles: UserProfile[], guideEmail: string, guideName: string): UserProfile | undefined {
  const email = (guideEmail || '').trim().toLowerCase();
  const norm = normalizeName(guideName);
  const direct = profiles.find(p =>
    (p.email && p.email.toLowerCase() === email) ||
    (p.name && normalizeName(p.name) === norm)
  );
  if (direct) return direct;
  if (email === NANDINI_GUIDE_EMAIL || norm === normalizeName('Dr. C Nandini')) {
    return profiles.find(p =>
      p.id === 'admin-hod' ||
      /nandini/i.test(p.name || '') ||
      (p.email || '').toLowerCase() === NANDINI_GUIDE_EMAIL
    );
  }
  return undefined;
}

class PBLStore {
  private profiles: UserProfile[] = [];
  private teams: Team[] = [];
  private deadlines: Deadline[] = [];
  private submissions: Submission[] = [];
  private evaluations: Evaluation[] = [];
  private guideMeetings: GuideMeeting[] = [];
  private notifications: NotificationItem[] = [];
  private auditLogs: AuditLogItem[] = [];
  private initialized = false;

  // Every page mounts several components that each ask for a sync. One shared
  // request (and a short freshness window) replaces three full downloads per page.
  private syncInFlight: Promise<void> | null = null;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSyncAt = 0;
  private static readonly SYNC_FRESH_MS = 15000;

  constructor() {
    this.initSeedData();
  }

  private initSeedData() {
    if (typeof window !== 'undefined') {
      const storedData = localStorage.getItem('pbl_portal_store_v10');
      if (storedData) {
        try {
          const parsed = JSON.parse(storedData);
          this.profiles = parsed.profiles || [];

          // Force update admin names & credentials from source of truth
          const admin = this.profiles.find((p: UserProfile) => p.role === 'admin' && (p.id === '180881' || p.email === 'paruparvathish@gmail.com'));
          if (admin) {
            admin.name = 'Mr. Parvathisha Pudugosula';
            admin.email = 'paruparvathish@gmail.com';
            admin.password = '03May@2002@';
          }
          const hod = this.profiles.find((p: UserProfile) => p.id === 'admin-hod' || p.email === 'hod.cse@dsatm.edu.in' || p.email === 'hodcse@dsatm.edu.in' || p.email === 'vp@dsatm.edu.in');
          if (hod) {
            hod.id = 'admin-hod';
            hod.role = 'admin';
            hod.name = 'Dr. C Nandini (Vice Principal & HOD)';
            hod.email = 'hodcse@dsatm.edu.in';
            hod.isActivated = true;
            hod.isFirstLogin = false;
            if (!hod.password) hod.password = 'HOD@CSE#2026';
          }
          const prin = this.profiles.find((p: UserProfile) => p.role === 'admin' && (p.id === 'admin-principal' || p.email === 'principal@dsatm.edu.in'));
          if (prin) {
            prin.name = 'Dr. M Ravishankar';
            prin.email = 'principal@dsatm.edu.in';
          }

          // Restore credentials backup
          try {
            const credsBackup = JSON.parse(localStorage.getItem('pbl_user_credentials_backup') || '{}');
            this.profiles.forEach(p => {
              const b = credsBackup[p.id] || (p.usn && credsBackup[p.usn]) || credsBackup[p.email];
              if (b && b.password) {
                p.password = b.password;
                p.isFirstLogin = false;
                p.passwordUpdatedAt = b.passwordUpdatedAt;
              }
            });
          } catch (e) { }

          this.teams = parsed.teams || [];

          // Synchronize 5th sem project titles and guides from latest RAW_PDF_SEED
          RAW_PDF_SEED.forEach(seedTeam => {
            const guideEmail = getGuideEmail(seedTeam.guideName);
            const guidePhone = getGuidePhone(seedTeam.guideName);
            let guideProfile = findGuideProfile(this.profiles, guideEmail, seedTeam.guideName);
            if (!guideProfile) {
              guideProfile = {
                id: `fac-${this.profiles.filter(p => p.role === 'faculty').length + 1}`,
                email: guideEmail,
                name: seedTeam.guideName,
                role: 'faculty',
                phone: guidePhone,
                staffCode: `F${1000 + this.profiles.filter(p => p.role === 'faculty').length + 1}`,
                isFirstLogin: true,
                createdAt: new Date().toISOString()
              };
              this.profiles.push(guideProfile);
            }

            const existing = this.teams.find(t => (t.semester || 5) === 5 && t.teamNumber === seedTeam.teamNumber && t.section === seedTeam.section);
            if (existing) {
              existing.guideName = seedTeam.guideName;
              existing.guideEmail = guideEmail;
              existing.guideId = guideProfile.id;
              if (!existing.projectTitle || existing.projectTitle === 'To Be Decided (TBD)' || existing.projectTitle.startsWith('4th Sem') || existing.projectTitle !== seedTeam.projectTitle) {
                existing.projectTitle = seedTeam.projectTitle;
                existing.projectDescription = seedTeam.projectDescription;
              }
              // Synchronize team members
              if (seedTeam.students && seedTeam.students.length > 0) {
                existing.members = seedTeam.students.map(s => {
                  const cleanUsn = s.usn.toUpperCase().trim();
                  let studProfile = this.profiles.find(p => p.usn === cleanUsn);
                  if (!studProfile) {
                    studProfile = {
                      id: `stud-${cleanUsn}`,
                      email: `${cleanUsn.toLowerCase()}@dsatm.edu.in`,
                      name: s.name,
                      usn: cleanUsn,
                      role: 'student',
                      section: seedTeam.section,
                      isFirstLogin: true,
                      createdAt: new Date().toISOString()
                    };
                    this.profiles.push(studProfile);
                  }
                  return studProfile;
                });
              }
            }
          });

          // Synchronize 4th sem project titles, guides, and auto-heal guideId allocations
          RAW_4TH_SEM_SEED.forEach(seedTeam => {
            const guideEmail = getGuideEmail(seedTeam.guideName);
            const guidePhone = getGuidePhone(seedTeam.guideName);
            let guideProfile = findGuideProfile(this.profiles, guideEmail, seedTeam.guideName);
            if (!guideProfile) {
              guideProfile = {
                id: `fac-${this.profiles.filter(p => p.role === 'faculty').length + 1}`,
                email: guideEmail,
                name: seedTeam.guideName,
                role: 'faculty',
                phone: guidePhone,
                staffCode: `F${1000 + this.profiles.filter(p => p.role === 'faculty').length + 1}`,
                isFirstLogin: true,
                createdAt: new Date().toISOString()
              };
              this.profiles.push(guideProfile);
            }

            const existing = this.teams.find(t => t.semester === 4 && t.teamNumber === seedTeam.teamNumber && t.section === seedTeam.section);
            if (existing) {
              existing.guideName = seedTeam.guideName;
              existing.guideEmail = guideEmail;
              existing.guideId = guideProfile.id;
            } else {
              const teamId = `team-4-${seedTeam.section}-${seedTeam.teamNumber}`;
              const expert4 = getIndustryExpertForTeam(4, seedTeam.section);
              const teamMembersList: UserProfile[] = (seedTeam.students || []).map(s => {
                const cleanUsn = s.usn.toUpperCase().trim();
                let stud = this.profiles.find(p => p.usn === cleanUsn);
                if (!stud) {
                  stud = {
                    id: `stud-${cleanUsn}`,
                    email: `${cleanUsn.toLowerCase()}@dsatm.edu.in`,
                    name: s.name,
                    usn: cleanUsn,
                    role: 'student',
                    section: seedTeam.section,
                    isFirstLogin: true,
                    createdAt: new Date().toISOString()
                  };
                  this.profiles.push(stud);
                }
                return stud;
              });

              this.teams.push({
                id: teamId,
                teamNumber: seedTeam.teamNumber,
                section: seedTeam.section,
                semester: 4,
                projectTitle: `4th Sem Research Paper (${seedTeam.teamNumber})`,
                projectDescription: `Research paper work under ${seedTeam.guideName}`,
                guideId: guideProfile.id,
                guideName: seedTeam.guideName,
                guideEmail: guideEmail,
                industryExpertId: expert4?.id,
                industryExpertName: expert4?.name,
                industryExpertEmail: expert4?.email,
                members: teamMembersList,
                researchPaperStatus: 'submitted',
                createdAt: new Date().toISOString()
              });
            }
          });
          this.deadlines = (parsed.deadlines || []).filter((d: any) =>
            d.id !== 'dl-guide-meeting' &&
            d.id !== 'dl-project-stmt' &&
            !d.title.toLowerCase().includes('problem statement')
          );
          if (!this.deadlines.some(d => d.id === 'dl-review-1' || d.title.toLowerCase().includes('1st review'))) {
            this.deadlines.push({
              id: 'dl-review-1',
              title: '1st Review Report',
              description: 'Upload your Phase 1 / 1st Review Report document (PDF or Word) for faculty guide review and evaluation.',
              deadlineType: 'submission',
              dueDate: '2026-11-25T17:00:00',
              applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
              submissionRequired: true,
              status: 'open',
              createdBy: '180881',
              createdAt: new Date().toISOString()
            });
          }
          // Review 2 awards 10 marks per student, so the milestone must exist for
          // faculty to grade (and for students to see those marks) without an
          // admin having to configure it first.
          if (!this.deadlines.some(d => d.id === 'dl-review-2' || d.title.toLowerCase().includes('2nd review') || d.title.toLowerCase().includes('second review'))) {
            this.deadlines.push({
              id: 'dl-review-2',
              title: '2nd Review Evaluation',
              description: 'Second review of your PBL project by the faculty guide. Each team member is evaluated individually, out of 10 marks.',
              deadlineType: 'review',
              dueDate: '2026-12-16T17:00:00',
              applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
              submissionRequired: false,
              status: 'open',
              createdBy: '180881',
              createdAt: new Date().toISOString()
            });
          }
          this.applyClosingMilestones();
          this.submissions = (parsed.submissions || []).filter((s: any) =>
            s.deadlineId !== 'dl-guide-meeting' &&
            s.deadlineId !== 'dl-project-stmt' &&
            !s.deadlineTitle?.toLowerCase().includes('problem statement')
          );
          this.evaluations = parsed.evaluations || [];
          this.guideMeetings = parsed.guideMeetings || [];
          this.notifications = parsed.notifications || [];
          this.auditLogs = parsed.auditLogs || [];

          // Ensure industry experts exist and have active access credentials
          DEFAULT_INDUSTRY_EXPERTS.forEach(exp => {
            const idx = this.profiles.findIndex(p => p.id === exp.id || p.email.toLowerCase() === exp.email.toLowerCase());
            if (idx >= 0) {
              this.profiles[idx] = mergeSeedIndustryExpert(this.profiles[idx], exp);
            } else {
              this.profiles.push(exp);
            }
          });

          // Ensure all teams have assigned industry expert details mapped
          this.teams.forEach(t => {
            const expert = getIndustryExpertForTeam(t.semester || 5, t.section);
            if (expert) {
              t.industryExpertId = expert.id;
              t.industryExpertName = expert.name;
              t.industryExpertEmail = expert.email;
            }
          });

          // Ensure Mrs. Megha D email is strictly megha-cse@dsatm.edu.in
          this.profiles.forEach(p => {
            if (p.id === 'fac-18' || p.name?.toLowerCase().includes('megha d') || p.email === 'shreyajayanth27@gmail.com') {
              p.email = 'megha-cse@dsatm.edu.in';
            }
          });
          this.teams.forEach(t => {
            if (t.guideEmail === 'shreyajayanth27@gmail.com' || (t.guideName && t.guideName.toLowerCase().includes('megha d'))) {
              t.guideEmail = 'megha-cse@dsatm.edu.in';
            }
          });

          this.initialized = true;

          // Local submissions missing on the server are pushed by syncFromSupabase's
          // unsynced check, so the whole store is no longer re-uploaded on every page load.
          return;
        } catch (e) {
          console.error("Error restoring PBL store:", e);
        }
      }
    } else {
      // Server-side (Node.js) runtime: initialize directly from backend/data.json
      try {
        const fs = require('fs');
        const path = require('path');
        const BACKEND_DATA_PATH = path.join(process.cwd(), 'backend', 'data.json');
        const TMP_DATA_PATH = '/tmp/pbl_backend_data.json';
        const sourcePath = fs.existsSync(BACKEND_DATA_PATH) ? BACKEND_DATA_PATH : (fs.existsSync(TMP_DATA_PATH) ? TMP_DATA_PATH : null);
        if (sourcePath) {
          const raw = fs.readFileSync(sourcePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
            this.profiles = parsed.profiles || [];
            this.teams = parsed.teams || [];
            this.deadlines = parsed.deadlines || [];
            this.submissions = parsed.submissions || [];
            this.evaluations = parsed.evaluations || [];
            this.guideMeetings = parsed.guideMeetings || [];
            this.notifications = parsed.notifications || [];
            this.auditLogs = parsed.auditLogs || [];

            // Ensure Mrs. Megha D email is strictly megha-cse@dsatm.edu.in
            this.profiles.forEach(p => {
              if (p.id === 'fac-18' || p.name?.toLowerCase().includes('megha d') || p.email === 'shreyajayanth27@gmail.com') {
                p.email = 'megha-cse@dsatm.edu.in';
              }
            });
            this.teams.forEach(t => {
              if (t.guideEmail === 'shreyajayanth27@gmail.com' || (t.guideName && t.guideName.toLowerCase().includes('megha d'))) {
                t.guideEmail = 'megha-cse@dsatm.edu.in';
              }
            });

            // Ensure HOD & Vice Principal account is strictly hodcse@dsatm.edu.in with admin executive access
            this.profiles.forEach(p => {
              if (p.id === 'admin-hod' || p.email === 'hod.cse@dsatm.edu.in' || p.email === 'hodcse@dsatm.edu.in' || (p.role === 'admin' && p.email === 'vp@dsatm.edu.in')) {
                p.id = 'admin-hod';
                p.role = 'admin';
                p.email = 'hodcse@dsatm.edu.in';
                p.name = 'Dr. C Nandini (Vice Principal & HOD)';
                p.isActivated = true;
                p.isFirstLogin = false;
                if (!p.password) p.password = 'HOD@CSE#2026';
              }
            });

            // The milestones of the closing Phase I weeks must exist on the server
            // too, so the reminder campaign and the deadlines API see them.
            this.applyClosingMilestones();
            this.initialized = true;
            return;
          }
        }
      } catch (e) {
        console.error("Server init store from disk error:", e);
      }
    }

    // Provision Main Admin & Executive Leadership Admins (HOD, Principal, Industry Person)
    const adminUser: UserProfile = {
      id: '180881',
      email: 'paruparvathish@gmail.com',
      name: 'Mr. Parvathisha Pudugosula',
      role: 'admin',
      phone: '9550011981',
      staffCode: 'F1030',
      password: '03May@2002@',
      isFirstLogin: false,
      isActivated: true,
      createdAt: new Date().toISOString()
    };

    const hodAdmin: UserProfile = {
      id: 'admin-hod',
      email: 'hodcse@dsatm.edu.in',
      name: 'Dr. C Nandini (Vice Principal & HOD)',
      role: 'admin',
      phone: '9972634890',
      password: 'HOD@CSE#2026',
      isFirstLogin: false,
      isActivated: true,
      createdAt: new Date().toISOString()
    };

    const principalAdmin: UserProfile = {
      id: 'admin-principal',
      email: 'principal@dsatm.edu.in',
      name: 'Dr. M Ravishankar',
      role: 'admin',
      password: 'DSATM@PRIN#984',
      isFirstLogin: false,
      isActivated: true,
      createdAt: new Date().toISOString()
    };

    const industryAdmin: UserProfile = {
      id: 'admin-industry',
      email: 'industry.expert@dsatm.edu.in',
      name: 'Mr. Rajesh Kumar (Industry Partner)',
      role: 'admin',
      password: 'IND@EXPERT#451',
      isFirstLogin: false,
      createdAt: new Date().toISOString()
    };

    this.profiles.push(adminUser, hodAdmin, principalAdmin, industryAdmin, ...DEFAULT_INDUSTRY_EXPERTS);

    const facultyMap = new Map<string, UserProfile>();
    // Dr. C Nandini's provisioned HOD account is her guide profile, so seeded
    // teams use it instead of creating a duplicate faculty record.
    const hodGuide = this.profiles.find(p => p.id === 'admin-hod');
    if (hodGuide) facultyMap.set(getGuideEmail('Dr. C Nandini'), hodGuide);

    RAW_PDF_SEED.forEach((seedTeam, idx) => {
      // Provision Faculty Guide if not present
      const guideEmail = getGuideEmail(seedTeam.guideName);
      const guidePhone = getGuidePhone(seedTeam.guideName);
      if (!facultyMap.has(guideEmail)) {
        const facProfile: UserProfile = {
          id: `fac-${facultyMap.size + 1}`,
          email: guideEmail,
          name: seedTeam.guideName,
          role: 'faculty',
          phone: guidePhone,
          staffCode: `F${1000 + facultyMap.size + 1}`,
          isFirstLogin: true,
          createdAt: new Date().toISOString()
        };
        facultyMap.set(guideEmail, facProfile);
        this.profiles.push(facProfile);
      }
      const guideObj = facultyMap.get(guideEmail)!;

      // Create Team (Semester 5)
      const teamId = `team-5-${seedTeam.section}-${seedTeam.teamNumber}`;
      const teamMembersList: UserProfile[] = [];

      seedTeam.students.forEach((s, sIdx) => {
        const cleanUsn = s.usn.toUpperCase().trim();
        let studProfile = this.profiles.find(p => p.usn === cleanUsn);
        if (!studProfile) {
          let hash = 0;
          for (let i = 0; i < cleanUsn.length; i++) hash = (hash << 5) - hash + cleanUsn.charCodeAt(i);
          const studentPhone = `98450${Math.abs(hash).toString().padStart(5, '0').slice(-5)}`;

          studProfile = {
            id: `stud-${cleanUsn}`,
            email: `${cleanUsn.toLowerCase()}@dsatm.edu.in`,
            name: s.name,
            usn: cleanUsn,
            role: 'student',
            section: seedTeam.section,
            phone: studentPhone,
            isFirstLogin: true,
            createdAt: new Date().toISOString()
          };
          this.profiles.push(studProfile);
        }
        teamMembersList.push(studProfile);
      });

      const expert5 = getIndustryExpertForTeam(5, seedTeam.section);
      const teamObj: Team = {
        id: teamId,
        teamNumber: seedTeam.teamNumber,
        section: seedTeam.section,
        semester: 5,
        projectTitle: seedTeam.projectTitle,
        projectDescription: seedTeam.projectDescription,
        guideId: guideObj.id,
        guideName: guideObj.name,
        guideEmail: guideObj.email,
        industryExpertId: expert5?.id,
        industryExpertName: expert5?.name,
        industryExpertEmail: expert5?.email,
        members: teamMembersList,
        createdAt: new Date().toISOString()
      };
      this.teams.push(teamObj);
    });

    // Seed 4th Semester Teams
    RAW_4TH_SEM_SEED.forEach((seedTeam) => {
      const guideEmail = getGuideEmail(seedTeam.guideName);
      const guidePhone = getGuidePhone(seedTeam.guideName);
      if (!facultyMap.has(guideEmail)) {
        const facProfile: UserProfile = {
          id: `fac-${facultyMap.size + 1}`,
          email: guideEmail,
          name: seedTeam.guideName,
          role: 'faculty',
          phone: guidePhone,
          staffCode: `F${1000 + facultyMap.size + 1}`,
          isFirstLogin: true,
          createdAt: new Date().toISOString()
        };
        facultyMap.set(guideEmail, facProfile);
        this.profiles.push(facProfile);
      }
      const guideObj = facultyMap.get(guideEmail)!;

      const teamId = `team-4-${seedTeam.section}-${seedTeam.teamNumber}`;
      const teamMembersList: UserProfile[] = [];

      seedTeam.students.forEach((s) => {
        const cleanUsn = s.usn.toUpperCase().trim();
        let studProfile = this.profiles.find(p => p.usn === cleanUsn);
        if (!studProfile) {
          studProfile = {
            id: `stud-${cleanUsn}`,
            email: `${cleanUsn.toLowerCase()}@dsatm.edu.in`,
            name: s.name,
            usn: cleanUsn,
            role: 'student',
            section: seedTeam.section,
            isFirstLogin: true,
            createdAt: new Date().toISOString()
          };
          this.profiles.push(studProfile);
        }
        teamMembersList.push(studProfile);
      });

      const expert4 = getIndustryExpertForTeam(4, seedTeam.section);
      const teamObj: Team = {
        id: teamId,
        teamNumber: seedTeam.teamNumber,
        section: seedTeam.section,
        semester: 4,
        projectTitle: `4th Sem Research Paper (${seedTeam.teamNumber})`,
        projectDescription: `Research paper work under ${seedTeam.guideName}`,
        guideId: guideObj.id,
        guideName: guideObj.name,
        guideEmail: guideObj.email,
        industryExpertId: expert4?.id,
        industryExpertName: expert4?.name,
        industryExpertEmail: expert4?.email,
        members: teamMembersList,
        researchPaperStatus: 'submitted',
        createdAt: new Date().toISOString()
      };
      this.teams.push(teamObj);
    });

    // Seed Standard Deadlines
    const dReview1: Deadline = {
      id: 'dl-review-1',
      title: '1st Review Report',
      description: 'Upload your Phase 1 / 1st Review Report document (PDF or Word) for faculty guide review and evaluation.',
      deadlineType: 'submission',
      dueDate: '2026-11-25T17:00:00',
      applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
      submissionRequired: true,
      status: 'open',
      createdBy: adminUser.id,
      createdAt: new Date().toISOString()
    };

    this.deadlines.push(dReview1);

    // Review 2 is graded out of 10 per student, with no document upload.
    this.deadlines.push({
      id: 'dl-review-2',
      title: '2nd Review Evaluation',
      description: 'Second review of your PBL project by the faculty guide. Each team member is evaluated individually, out of 10 marks.',
      deadlineType: 'review',
      dueDate: '2026-12-16T17:00:00',
      applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
      submissionRequired: false,
      status: 'open',
      createdBy: adminUser.id,
      createdAt: new Date().toISOString()
    });

    this.applyClosingMilestones();

    // Initial audit log
    this.auditLogs.push({
      id: 'audit-001',
      userId: adminUser.id,
      userName: adminUser.name,
      userRole: 'admin',
      action: 'System Database Initialized',
      entityType: 'System',
      details: { totalProfiles: this.profiles.length, totalTeams: this.teams.length },
      createdAt: new Date().toISOString()
    });

    this.save(true);
    this.initialized = true;
  }

  public save(skipCloudSync: boolean = false) {
    if (typeof window !== 'undefined') {
      try {
        // Strip large base64 file data before persisting to localStorage
        // Large files are safely cached in IndexedDB via idb-storage.ts
        const lightweightSubmissions = this.submissions.map(s => {
          if (s.fileData && s.fileData.length > 50000) {
            const { fileData, ...rest } = s;
            return rest;
          }
          return s;
        });

        // Strip heavy base64 proof images (>5000 chars) from teams to guarantee mobile localStorage never hits QuotaExceededError
        // Cache heavy proof data into IndexedDB so it is never lost across sessions
        const lightweightTeams = this.teams.map(t => {
          if (t.researchPaperProofPath && t.researchPaperProofPath.length > 5000) {
            if (typeof window !== 'undefined') {
              saveFileToIdb(`proof_${t.id}`, t.researchPaperProofPath).catch(() => {});
            }
            const { researchPaperProofPath, ...rest } = t;
            return rest;
          }
          return t;
        });

        const storeString = JSON.stringify({
          profiles: this.profiles,
          teams: lightweightTeams,
          deadlines: this.deadlines,
          submissions: lightweightSubmissions,
          evaluations: this.evaluations,
          guideMeetings: this.guideMeetings,
          notifications: this.notifications,
          auditLogs: this.auditLogs
        });

        try {
          localStorage.setItem('pbl_portal_store_v10', storeString);
        } catch (storageErr) {
          console.warn("Storage quota limit reached, saving minimal store:", storageErr);
          try {
            localStorage.setItem('pbl_portal_store_v10', JSON.stringify({
              profiles: this.profiles.filter(p => !p.isFirstLogin || p.role === 'admin'),
              teams: lightweightTeams.filter(t => t.researchPaperProofName || (t.projectTitle && t.projectTitle !== 'To Be Decided (TBD)')),
              deadlines: this.deadlines,
              submissions: lightweightSubmissions,
              evaluations: this.evaluations,
              guideMeetings: this.guideMeetings,
              notifications: this.notifications,
              auditLogs: this.auditLogs.slice(0, 100)
            }));
          } catch {}
        }

        // Saves that happen together are grouped into one upload.
        if (!skipCloudSync) {
          this.scheduleCloudSync();
        }
      } catch (e) {
        console.error("Save store error:", e);
      }
    } else {
      // Server-side (Node.js) runtime: write directly to backend/data.json & /tmp fallback.
      // On Vercel the project folder is read-only and each API route already saves
      // its own change to the shared database, so rewriting the whole dataset to
      // disk and re-uploading every record is skipped there to save CPU.
      if (process.env.VERCEL) return;
      try {
        const fs = require('fs');
        const path = require('path');
        const BACKEND_DATA_PATH = path.join(process.cwd(), 'backend', 'data.json');
        const TMP_DATA_PATH = '/tmp/pbl_backend_data.json';

        const lightweightSubmissions = this.submissions.map((s: any) => {
          if (s.fileData && s.fileData.length > 50000) {
            const { fileData, ...rest } = s;
            return rest;
          }
          return s;
        });

        const dataToSave = {
          profiles: this.profiles,
          teams: this.teams,
          deadlines: this.deadlines,
          submissions: lightweightSubmissions,
          evaluations: this.evaluations,
          guideMeetings: this.guideMeetings,
          notifications: this.notifications,
          auditLogs: this.auditLogs
        };

        try {
          fs.writeFileSync(BACKEND_DATA_PATH, JSON.stringify(dataToSave, null, 2), 'utf8');
        } catch {
          try {
            fs.writeFileSync(TMP_DATA_PATH, JSON.stringify(dataToSave, null, 2), 'utf8');
          } catch {}
        }

        if (!skipCloudSync) {
          this.scheduleCloudSync();
        }
      } catch (e) {
        console.error("Server save store error:", e);
      }
    }
  }

  /**
   * Pulls the shared snapshot. Concurrent callers share one request, and calls
   * within SYNC_FRESH_MS of the last sync reuse it unless `force` is set (use
   * force after a write or for a manual refresh button).
   */
  public syncFromSupabase(force: boolean = false): Promise<void> {
    if (typeof window === 'undefined') return this.runSyncFromSupabase(force);

    if (this.syncInFlight) {
      return force ? this.syncInFlight.then(() => this.syncFromSupabase(true)) : this.syncInFlight;
    }
    if (!force && Date.now() - this.lastSyncAt < PBLStore.SYNC_FRESH_MS) {
      return Promise.resolve();
    }

    this.syncInFlight = this.runSyncFromSupabase(force).finally(() => {
      this.lastSyncAt = Date.now();
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async runSyncFromSupabase(force: boolean = false) {
    try {
      const getFastApiUrl = () => {
        if (process.env.FASTAPI_ENABLED !== 'true') return '';
        if (typeof window !== 'undefined') {
          // On mobile devices or remote clients, NEVER attempt 127.0.0.1 / localhost to avoid connection timeouts and mixed-content security blocks
          if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
            return '';
          }
          if (window.location.protocol === 'https:' && process.env.NEXT_PUBLIC_FASTAPI_URL?.startsWith('http://')) {
            return '';
          }
        }
        if (process.env.NEXT_PUBLIC_FASTAPI_URL && !process.env.NEXT_PUBLIC_FASTAPI_URL.includes('backend-beta-kohl-9pcedk6q96.vercel.app')) {
          return process.env.NEXT_PUBLIC_FASTAPI_URL;
        }
        return '';
      };

      const fastApiUrl = getFastApiUrl();
      let res: Response | null = null;
      if (fastApiUrl) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 2000);
          res = await fetch(`${fastApiUrl}/api/db`, { mode: 'cors', signal: controller.signal });
          clearTimeout(timeoutId);
        } catch {
          // Fallback to internal /api/db proxy
        }
      }
      if (!res || !res.ok) {
        // A forced refresh skips the server's short snapshot cache so a change
        // just saved from this device is visible right away.
        res = await fetch(force ? '/api/db?fresh=1' : '/api/db');
      }
      if (res && res.ok) {
        const data = await res.json();
        if (data.profiles && Array.isArray(data.profiles)) {
          let credsBackup: Record<string, any> = {};
          if (typeof window !== 'undefined') {
            try {
              credsBackup = JSON.parse(localStorage.getItem('pbl_user_credentials_backup') || '{}');
            } catch (e) { }
          }

          const incomingMap = new Map<string, UserProfile>(data.profiles.map((p: UserProfile) => [p.id, p]));
          this.profiles = this.profiles.map((localProf) => {
            const incoming = incomingMap.get(localProf.id);
            if (!incoming) return localProf;

            const backup = credsBackup[localProf.id] || (localProf.usn && credsBackup[localProf.usn]) || credsBackup[localProf.email];
            const localHasCustomPass = !!localProf.password && localProf.isFirstLogin === false;
            const backupHasCustomPass = backup && !!backup.password && backup.isFirstLogin === false;
            const incomingHasCustomPass = !!incoming.password && incoming.isFirstLogin === false;

            let finalPass = incoming.password;
            let finalIsFirstLogin = incoming.isFirstLogin;
            let finalUpdatedAt = incoming.passwordUpdatedAt;

            if (localHasCustomPass || backupHasCustomPass) {
              finalPass = localProf.password || backup?.password;
              finalIsFirstLogin = false;
              finalUpdatedAt = localProf.passwordUpdatedAt || backup?.passwordUpdatedAt || new Date().toISOString();
            } else if (incomingHasCustomPass) {
              finalPass = incoming.password;
              finalIsFirstLogin = false;
              finalUpdatedAt = incoming.passwordUpdatedAt || new Date().toISOString();
              if (typeof window !== 'undefined') {
                const bRec = { password: finalPass, isFirstLogin: false, passwordUpdatedAt: finalUpdatedAt };
                credsBackup[localProf.id] = bRec;
                if (localProf.usn) credsBackup[localProf.usn] = bRec;
                if (localProf.email) credsBackup[localProf.email] = bRec;
              }
            }

            return {
              ...incoming,
              password: finalPass,
              isFirstLogin: finalIsFirstLogin !== undefined ? finalIsFirstLogin : localProf.isFirstLogin,
              phone: localProf.phone || incoming.phone,
              passwordUpdatedAt: finalUpdatedAt
            };
          });

          data.profiles.forEach((p: UserProfile) => {
            if (!this.profiles.some(local => local.id === p.id)) {
              this.profiles.push(p);
            }
          });

          if (typeof window !== 'undefined') {
            try {
              localStorage.setItem('pbl_user_credentials_backup', JSON.stringify(credsBackup));
            } catch (e) {}
            this.save(true);
          }
        }

        // Intelligent merge for teams: preserve newer local updates
        if (data.teams && Array.isArray(data.teams)) {
          const incomingMap = new Map<string, Team>(data.teams.map((t: Team) => [t.id, t]));
          this.teams = this.teams.map((localTeam) => {
            const incoming = incomingMap.get(localTeam.id);
            if (!incoming) return localTeam;

            const localTime = localTeam.researchPaperUpdatedAt ? new Date(localTeam.researchPaperUpdatedAt).getTime() : 0;
            const incomingTime = incoming.researchPaperUpdatedAt ? new Date(incoming.researchPaperUpdatedAt).getTime() : 0;
            const clearedAt = Math.max(
              localTeam.researchPaperProofClearedAt ? new Date(localTeam.researchPaperProofClearedAt).getTime() : 0,
              incoming.researchPaperProofClearedAt ? new Date(incoming.researchPaperProofClearedAt).getTime() : 0
            );
            // A proof that was removed on another device must not be restored from
            // this browser's older cached copy.
            const localProofCleared = clearedAt > 0 && localTime <= clearedAt;

            if (!localProofCleared && (localTime > incomingTime || (localTeam.researchPaperProofName && !incoming.researchPaperProofName))) {
              return {
                ...incoming,
                researchPaperStatus: localTeam.researchPaperStatus || incoming.researchPaperStatus,
                researchPaperProofName: localTeam.researchPaperProofName,
                researchPaperProofPath: localTeam.researchPaperProofPath,
                researchPaperUpdatedAt: localTeam.researchPaperUpdatedAt || incoming.researchPaperUpdatedAt,
              };
            }
            return incoming;
          });

          data.teams.forEach((t: Team) => {
            if (!this.teams.some(local => local.id === t.id)) {
              this.teams.push(t);
            }
          });
        }

        if (data.deadlines && Array.isArray(data.deadlines) && data.deadlines.length > 0) {
          const filteredIncoming = data.deadlines.filter((d: any) =>
            d.id !== 'dl-guide-meeting' &&
            d.id !== 'dl-project-stmt' &&
            !d.title?.toLowerCase().includes('problem statement')
          );
          if (filteredIncoming.length > 0) {
            this.deadlines = filteredIncoming;
          }
        }
        if (!this.deadlines.some(d => d.id === 'dl-review-1' || d.title.toLowerCase().includes('1st review'))) {
          this.deadlines.push({
            id: 'dl-review-1',
            title: '1st Review Report',
            description: 'Upload your Phase 1 / 1st Review Report document (PDF or Word) for faculty guide review and evaluation.',
            deadlineType: 'submission',
            dueDate: '2026-11-25T17:00:00',
            applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
            submissionRequired: true,
            status: 'open',
            createdBy: '180881',
            createdAt: new Date().toISOString()
          });
        }
        // Review 2 awards 10 marks per student, so the milestone must exist for
        // faculty to grade (and for students to see those marks) without an
        // admin having to configure it first.
        if (!this.deadlines.some(d => d.id === 'dl-review-2' || d.title.toLowerCase().includes('2nd review') || d.title.toLowerCase().includes('second review'))) {
          this.deadlines.push({
            id: 'dl-review-2',
            title: '2nd Review Evaluation',
            description: 'Second review of your PBL project by the faculty guide. Each team member is evaluated individually, out of 10 marks.',
            deadlineType: 'review',
            dueDate: '2026-12-16T17:00:00',
            applicableSections: ['A', 'B', 'C', 'D', 'E', 'F'],
            submissionRequired: false,
            status: 'open',
            createdBy: '180881',
            createdAt: new Date().toISOString()
          });
        }

        // Intelligent non-destructive merge for submissions: NEVER let remote empty arrays wipe out local submissions
        if (data.submissions && Array.isArray(data.submissions) && data.submissions.length > 0) {
          const incomingSubMap = new Map<string, Submission>(
            data.submissions
              .filter((s: any) => s.deadlineId !== 'dl-guide-meeting' && s.deadlineId !== 'dl-project-stmt')
              .map((s: Submission) => [s.id, s])
          );

          this.submissions = this.submissions.map(localSub => {
            const incoming = incomingSubMap.get(localSub.id);
            if (!incoming) return localSub;
            return {
              ...incoming,
              fileData: localSub.fileData || incoming.fileData,
              isLocked: localSub.isLocked !== undefined ? localSub.isLocked : incoming.isLocked,
            };
          });

          data.submissions.forEach((s: Submission) => {
            if (s.deadlineId !== 'dl-guide-meeting' && s.deadlineId !== 'dl-project-stmt') {
              if (!this.submissions.some(local => local.id === s.id)) {
                this.submissions.push(s);
              }
            }
          });
        }

        this.applyClosingMilestones();

        // A deadline that was deliberately cleared must stay empty on this device
        // too, so students submit their reports afresh instead of inheriting a
        // cached copy from another browser.
        const resetAt = (data as any).submissionsResetAt as string | undefined;
        if (resetAt) {
          const resetTime = new Date(resetAt).getTime();
          const resetDeadline = (data as any).submissionsResetDeadlineId as string | undefined;
          if (!Number.isNaN(resetTime)) {
            this.submissions = this.submissions.filter(s => {
              if (resetDeadline && s.deadlineId && s.deadlineId !== resetDeadline) return true;
              const submittedTime = s.submissionTime ? new Date(s.submissionTime).getTime() : NaN;
              return !Number.isNaN(submittedTime) && submittedTime > resetTime;
            });
          }
        }

        // Bidirectional sync: if local client has submissions that the remote server is missing, push local submissions to the server!
        if (this.submissions.length > 0) {
          const serverIds = new Set((data.submissions || []).map((s: any) => s.id));
          const hasUnsynced = this.submissions.some(s => !serverIds.has(s.id));
          if (hasUnsynced) {
            this.syncToSupabase().catch(() => {});
          }
        }

        // Bidirectional team sync: if local client has teams with research paper proofs, custom statuses, or newer updates missing on server, push local teams to server!
        if (this.teams.length > 0 && Array.isArray(data.teams)) {
          const serverTeamsMap = new Map<string, any>((data.teams || []).map((t: any) => [t.id, t]));
          const unsyncedTeams = this.teams.filter(localTeam => {
            const serverTeam: any = serverTeamsMap.get(localTeam.id);
            if (!serverTeam) return false;
            const localHasProof = Boolean(localTeam.researchPaperProofName || localTeam.researchPaperProofPath);
            const serverHasProof = Boolean(serverTeam.researchPaperProofName || serverTeam.researchPaperProofPath);
            const localCustomStatus = localTeam.researchPaperStatus && localTeam.researchPaperStatus !== 'submitted';
            const serverDefaultStatus = !serverTeam.researchPaperStatus || serverTeam.researchPaperStatus === 'submitted';
            const localTime = localTeam.researchPaperUpdatedAt ? new Date(localTeam.researchPaperUpdatedAt).getTime() : 0;
            const serverTime = serverTeam.researchPaperUpdatedAt ? new Date(serverTeam.researchPaperUpdatedAt).getTime() : 0;
            const clearedAtMs = Math.max(
              localTeam.researchPaperProofClearedAt ? new Date(localTeam.researchPaperProofClearedAt).getTime() : 0,
              serverTeam.researchPaperProofClearedAt ? new Date(serverTeam.researchPaperProofClearedAt).getTime() : 0
            );
            // A cleared proof must not be pushed back up from this browser's cache.
            if (clearedAtMs > 0 && localTime <= clearedAtMs) return false;
            return (localHasProof && !serverHasProof) || (localCustomStatus && serverDefaultStatus) || (localTime > serverTime);
          });

          if (unsyncedTeams.length > 0 && typeof window !== 'undefined') {
            fetch('/api/teams', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ teams: unsyncedTeams })
            }).catch(() => {});
          }
        }

        // Unconditionally synchronize 4th sem project titles, guides, and auto-heal guideId allocations
        RAW_4TH_SEM_SEED.forEach(seedTeam => {
          const guideEmail = getGuideEmail(seedTeam.guideName);
          const guidePhone = getGuidePhone(seedTeam.guideName);
          let guideProfile = findGuideProfile(this.profiles, guideEmail, seedTeam.guideName);
          if (!guideProfile) {
            guideProfile = {
              id: `fac-${this.profiles.filter(p => p.role === 'faculty').length + 1}`,
              email: guideEmail,
              name: seedTeam.guideName,
              role: 'faculty',
              phone: guidePhone,
              staffCode: `F${1000 + this.profiles.filter(p => p.role === 'faculty').length + 1}`,
              isFirstLogin: true,
              createdAt: new Date().toISOString()
            };
            this.profiles.push(guideProfile);
          }

          const existing = this.teams.find(t => t.semester === 4 && t.teamNumber === seedTeam.teamNumber && t.section === seedTeam.section);
          if (existing) {
            existing.guideName = seedTeam.guideName;
            existing.guideEmail = guideEmail;
            existing.guideId = guideProfile.id;
          } else {
            const teamId = `team-4-${seedTeam.section}-${seedTeam.teamNumber}`;
            const expert4 = getIndustryExpertForTeam(4, seedTeam.section);
            const teamMembersList: UserProfile[] = (seedTeam.students || []).map(s => {
              const cleanUsn = s.usn.toUpperCase().trim();
              let stud = this.profiles.find(p => p.usn === cleanUsn);
              if (!stud) {
                stud = {
                  id: `stud-${cleanUsn}`,
                  email: `${cleanUsn.toLowerCase()}@dsatm.edu.in`,
                  name: s.name,
                  usn: cleanUsn,
                  role: 'student',
                  section: seedTeam.section,
                  isFirstLogin: true,
                  createdAt: new Date().toISOString()
                };
                this.profiles.push(stud);
              }
              return stud;
            });

            this.teams.push({
              id: teamId,
              teamNumber: seedTeam.teamNumber,
              section: seedTeam.section,
              semester: 4,
              projectTitle: `4th Sem Research Paper (${seedTeam.teamNumber})`,
              projectDescription: `Research paper work under ${seedTeam.guideName}`,
              guideId: guideProfile.id,
              guideName: seedTeam.guideName,
              guideEmail: guideEmail,
              industryExpertId: expert4?.id,
              industryExpertName: expert4?.name,
              industryExpertEmail: expert4?.email,
              members: teamMembersList,
              researchPaperStatus: 'submitted',
              createdAt: new Date().toISOString()
            });
          }
        });

        // Unconditionally synchronize 5th sem guides and allocations
        RAW_PDF_SEED.forEach(seedTeam => {
          const guideEmail = getGuideEmail(seedTeam.guideName);
          let guideProfile = findGuideProfile(this.profiles, guideEmail, seedTeam.guideName);
          const existing = this.teams.find(t => (t.semester || 5) === 5 && t.teamNumber === seedTeam.teamNumber && t.section === seedTeam.section);
          if (existing && guideProfile) {
            existing.guideName = seedTeam.guideName;
            existing.guideEmail = guideEmail;
            existing.guideId = guideProfile.id;
          }
        });

        // Intelligent non-destructive merge for evaluations
        if (data.evaluations && Array.isArray(data.evaluations) && data.evaluations.length > 0) {
          const incomingEvalMap = new Map<string, Evaluation>(
            data.evaluations.map((e: Evaluation) => [e.id, normalizeEvaluationLock(e)])
          );
          this.evaluations = this.evaluations.map(localRaw => {
            const localEval = normalizeEvaluationLock(localRaw);
            const incoming = incomingEvalMap.get(localEval.id);
            if (!incoming) return localEval;
            // Locked marks are final: a stale copy must never replace them.
            // Only an unlock recorded after that lock (administrator action)
            // replaces the locked local copy.
            if (localEval.isLocked) {
              const incomingUnlockedAt = incoming.unlockedAt ? Date.parse(incoming.unlockedAt) : 0;
              const localLockedAt = localEval.lockedAt ? Date.parse(localEval.lockedAt) : 0;
              if (!(incomingUnlockedAt > localLockedAt)) return localEval;
            }
            return incoming;
          });
          data.evaluations.forEach((raw: Evaluation) => {
            const e = normalizeEvaluationLock(raw);
            if (!this.evaluations.some(local => local.id === e.id)) {
              this.evaluations.push(e);
            }
          });
        }

        // Intelligent non-destructive merge for guide meetings
        if (data.guideMeetings && Array.isArray(data.guideMeetings) && data.guideMeetings.length > 0) {
          const incomingMeetingMap = new Map<string, GuideMeeting>(data.guideMeetings.map((m: GuideMeeting) => [m.id, m]));
          this.guideMeetings = this.guideMeetings.map(localMeeting => {
            const incoming = incomingMeetingMap.get(localMeeting.id);
            return incoming || localMeeting;
          });
          data.guideMeetings.forEach((m: GuideMeeting) => {
            if (!this.guideMeetings.some(local => local.id === m.id)) {
              this.guideMeetings.push(m);
            }
          });
        }

        if (data.notifications && Array.isArray(data.notifications) && data.notifications.length > 0) {
          data.notifications.forEach((n: NotificationItem) => {
            if (!this.notifications.some(local => local.id === n.id)) {
              this.notifications.push(n);
            }
          });
        }

        if (data.auditLogs && Array.isArray(data.auditLogs) && data.auditLogs.length > 0) {
          data.auditLogs.forEach((a: AuditLogItem) => {
            if (!this.auditLogs.some(local => local.id === a.id)) {
              this.auditLogs.push(a);
            }
          });
        }

        // Ensure industry experts exist and have active access credentials
        DEFAULT_INDUSTRY_EXPERTS.forEach(exp => {
          const idx = this.profiles.findIndex(p => p.id === exp.id || p.email.toLowerCase() === exp.email.toLowerCase());
          if (idx >= 0) {
            this.profiles[idx] = mergeSeedIndustryExpert(this.profiles[idx], exp);
          } else {
            this.profiles.push(exp);
          }
        });

        // Ensure all teams have assigned industry expert details mapped
        this.teams.forEach(t => {
          if (!t.industryExpertId || !t.industryExpertName) {
            const expert = getIndustryExpertForTeam(t.semester || 5, t.section);
            if (expert) {
              t.industryExpertId = expert.id;
              t.industryExpertName = expert.name;
              t.industryExpertEmail = expert.email;
            }
          }
        });

        if (typeof window !== 'undefined') {
          const lightweightSubmissions = this.submissions.map(s => {
            if (s.fileData && s.fileData.length > 50000) {
              const { fileData, ...rest } = s;
              return rest;
            }
            return s;
          });

          const lightweightTeams = this.teams.map(t => {
            if (t.researchPaperProofPath && t.researchPaperProofPath.length > 5000) {
              const { researchPaperProofPath, ...rest } = t;
              return rest;
            }
            return t;
          });

          const storeString = JSON.stringify({
            profiles: this.profiles,
            teams: lightweightTeams,
            deadlines: this.deadlines,
            submissions: lightweightSubmissions,
            evaluations: this.evaluations,
            guideMeetings: this.guideMeetings,
            notifications: this.notifications,
            auditLogs: this.auditLogs
          });

          try {
            localStorage.setItem('pbl_portal_store_v10', storeString);
          } catch (storageErr) {
            console.warn("Storage quota limit reached during sync, saving minimal store:", storageErr);
            try {
              localStorage.setItem('pbl_portal_store_v10', JSON.stringify({
                profiles: this.profiles.filter(p => !p.isFirstLogin || p.role === 'admin'),
                teams: lightweightTeams.filter(t => t.researchPaperProofName || (t.projectTitle && t.projectTitle !== 'To Be Decided (TBD)')),
                deadlines: this.deadlines,
                submissions: lightweightSubmissions,
                evaluations: this.evaluations,
                guideMeetings: this.guideMeetings,
                notifications: this.notifications,
                auditLogs: this.auditLogs.slice(0, 100)
              }));
            } catch {}
          }
        }
      }
    } catch (err) {
      console.error('Sync from backend API failed', err);
    }
  }

  /**
   * Groups saves that happen close together (a click that touches several
   * records, or several panels saving at once) into ONE upload instead of one
   * whole-store POST each. A page that needs an immediate upload still awaits
   * `syncToSupabase()` directly.
   */
  public scheduleCloudSync(delayMs: number = 2000) {
    if (typeof window === 'undefined') {
      this.syncToSupabase().catch(() => {});
      return;
    }
    if (this.pendingSyncTimer) clearTimeout(this.pendingSyncTimer);
    this.pendingSyncTimer = setTimeout(() => {
      this.pendingSyncTimer = null;
      this.syncToSupabase().catch(() => {});
    }, delayMs);
  }

  public async syncToSupabase() {
    // Local data just changed, so the next read must go to the server.
    this.lastSyncAt = 0;
    if (this.pendingSyncTimer) {
      clearTimeout(this.pendingSyncTimer);
      this.pendingSyncTimer = null;
    }
    try {
      const lightweightSubmissions = this.submissions.map(s => {
        let slim: any = s;
        if (s.fileData && s.fileData.length > 100000) {
          const { fileData, ...rest } = s;
          slim = rest;
        }
        // The document itself is uploaded once through /api/submissions/file;
        // never send it again inside filePath with every store sync.
        if (typeof slim.filePath === 'string' && slim.filePath.startsWith('data:')) {
          slim = { ...slim, filePath: submissionFileUrl(slim.id) };
        }
        return slim;
      });

      // Proofs travel through /api/teams; the store sync only carries references.
      const lightweightTeams = this.teams.map(t => stripInlineTeamProof(t));

      // Audit entries travel one at a time through /api/audit/log, so they are
      // deliberately absent here: a browser's partial list must never replace
      // the server's audit trail.
      const payload = JSON.stringify({
        profiles: this.profiles,
        teams: lightweightTeams,
        deadlines: this.deadlines,
        submissions: lightweightSubmissions,
        evaluations: this.evaluations,
        guideMeetings: this.guideMeetings,
        notifications: this.notifications
      });

      const getFastApiUrl = () => {
        if (process.env.FASTAPI_ENABLED !== 'true') return '';
        if (typeof window !== 'undefined') {
          // On mobile devices or remote clients, NEVER attempt 127.0.0.1 / localhost to avoid connection timeouts and mixed-content security blocks
          if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
            return '';
          }
          if (window.location.protocol === 'https:' && process.env.NEXT_PUBLIC_FASTAPI_URL?.startsWith('http://')) {
            return '';
          }
        }
        if (process.env.NEXT_PUBLIC_FASTAPI_URL && !process.env.NEXT_PUBLIC_FASTAPI_URL.includes('backend-beta-kohl-9pcedk6q96.vercel.app')) {
          return process.env.NEXT_PUBLIC_FASTAPI_URL;
        }
        return '';
      };

      const fastApiUrl = getFastApiUrl();
      if (fastApiUrl) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 2000);
          await fetch(`${fastApiUrl}/api/db`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            mode: 'cors',
            signal: controller.signal
          });
          clearTimeout(timeoutId);
        } catch {
          // Fallback to Next.js /api/db
        }
      }

      if (typeof window !== 'undefined') {
        // Compressed in the browser when possible: ~0.5 MB of JSON becomes ~40 KB.
        const encoded = await encodeJsonBody(payload);
        await fetch('/api/db', {
          method: 'POST',
          headers: encoded.headers,
          body: encoded.body
        }).catch(() => { });
      } else {
        // Server-side: sync submissions and dynamic records to Cloud KV
        try {
          const { saveCloudSubmissionsBatch, saveCloudDynamicStore } = await import('./cloud-sync');
          const tasks: Promise<any>[] = [];
          if (lightweightSubmissions.length > 0) {
            tasks.push(saveCloudSubmissionsBatch(lightweightSubmissions));
          }
          tasks.push(saveCloudDynamicStore({
            evaluations: this.evaluations.slice(0, 500),
            guideMeetings: this.guideMeetings.slice(0, 500),
            teams: this.teams.filter((t: any) => t.researchPaperProofName || (t.researchPaperStatus && t.researchPaperStatus !== 'submitted') || (t.projectTitle && t.projectTitle !== 'To Be Decided (TBD)')).slice(0, 500)
          }));
          await Promise.all(tasks).catch(() => {});
        } catch {}
      }
    } catch (err) {
      console.error('Sync to backend API failed', err);
    }
  }



  // --- Auth & Users ---
  public findUserByUsernameOrEmail(identifier: string): UserProfile | undefined {
    if (!identifier) return undefined;
    const clean = identifier.trim().toLowerCase();
    const cleanDigits = clean.replace(/\D/g, '');
    const cleanAlpha = clean.replace(/[^a-z0-9]/g, '');
    const cleanPrefix = clean.includes('@') ? clean.split('@')[0] : '';

    // 1. Special Admin & Leadership Accounts (Priority check)
    // The main administrator signs in with this email address only, so the
    // faculty account belonging to the same person never resolves to it.
    const SUPER_ADMIN_EMAIL = 'paruparvathish@gmail.com';
    const isSuperAdminProfile = (p: UserProfile) =>
      (p?.email || '').toLowerCase() === SUPER_ADMIN_EMAIL || p?.id === '180881';

    if (clean === SUPER_ADMIN_EMAIL) {
      return this.profiles.find(p => (p.email || '').toLowerCase() === SUPER_ADMIN_EMAIL);
    }
    if (clean === '180881' || clean === 'parvathisha-cse@dsatm.edu.in') {
      return this.profiles.find(
        p => (p.email || '').toLowerCase() === 'parvathisha-cse@dsatm.edu.in' && !isSuperAdminProfile(p)
      );
    }
    if (
      clean.includes('nandini') ||
      ['hod', 'hodcse', 'hod_cse', 'hod cse', 'vp', 'viceprincipal', 'vice principal', 'vice-principal'].includes(clean) ||
      clean === 'hod.cse@dsatm.edu.in' ||
      clean === 'hodcse@dsatm.edu.in' ||
      clean === 'vp@dsatm.edu.in'
    ) {
      return this.profiles.find(p => p.id === 'admin-hod' || (p.role === 'admin' && (p.email === 'hodcse@dsatm.edu.in' || p.email === 'vp@dsatm.edu.in' || p.email === 'hod.cse@dsatm.edu.in')) || p.email === 'hodcse@dsatm.edu.in' || p.email === 'vp@dsatm.edu.in');
    }
    if (
      clean.includes('ravishankar') ||
      clean.includes('principal') ||
      ['prin', 'principal office', 'principaldsatm'].includes(clean) ||
      clean === 'principal@dsatm.edu.in'
    ) {
      return this.profiles.find(p => p.id === 'admin-principal' || p.email === 'principal@dsatm.edu.in');
    }

    // 2. Direct matches (email, USN, ID, staff code, phone, exact industry ID)
    let found = this.profiles.find(p => {
      if (isSuperAdminProfile(p)) return false;
      const email = p.email?.toLowerCase();
      const usn = p.usn?.toLowerCase();
      const uid = p.id?.toLowerCase();
      const staffCode = p.staffCode?.toLowerCase();
      const phone = p.phone?.toLowerCase();
      const phoneDigits = p.phone ? p.phone.replace(/\D/g, '') : '';
      const emailPrefix = email ? email.split('@')[0] : '';

      return (
        email === clean ||
        emailPrefix === clean ||
        (cleanPrefix && usn === cleanPrefix) ||
        (clean.endsWith('@dsatm.edu.in') && usn === cleanPrefix) ||
        usn === clean ||
        uid === clean ||
        staffCode === clean ||
        phone === clean ||
        (cleanDigits.length >= 7 && phoneDigits === cleanDigits) ||
        (p.id?.startsWith('industry-') && uid === `industry-${clean}`)
      );
    });

    if (found) return found;

    // 3. Industry Expert Aliases (Girish, Raghu, Raja Shekhar, Manasa, Harshitha)
    if (clean.includes('raghu')) {
      const exp = this.profiles.find(p => p.id === 'industry-raghu');
      if (exp) return exp;
    }
    if (clean.includes('girish')) {
      const exp = this.profiles.find(p => p.id === 'industry-girish');
      if (exp) return exp;
    }
    if (clean.includes('raja') || clean.includes('shekhar')) {
      const exp = this.profiles.find(p => p.id === 'industry-rajashekhar');
      if (exp) return exp;
    }
    if (clean.includes('manasa')) {
      const exp = this.profiles.find(p => p.id === 'industry-manasa');
      if (exp) return exp;
    }
    if (clean.includes('harshitha')) {
      const exp = this.profiles.find(p => p.id === 'industry-harshitha');
      if (exp) return exp;
    }

    // 4. Fuzzy Name & Email prefix matching across all faculty and students (bi-directional substring)
    const cleanEmailPrefix = clean.includes('@') ? clean.split('@')[0].replace(/[^a-z0-9]/g, '') : cleanAlpha;
    found = this.profiles.find(p => {
      if (isSuperAdminProfile(p)) return false;
      const name = (p.name || '').toLowerCase();
      const nameAlpha = name.replace(/[^a-z0-9]/g, '');
      const cleanNameOnly = name.replace(/^(mr\.|mrs\.|ms\.|dr\.)\s*/i, '').replace(/[^a-z0-9]/g, '');
      const email = (p.email || '').toLowerCase();
      const emailPrefix = email ? email.split('@')[0] : '';
      const emailAlpha = emailPrefix.replace(/[^a-z0-9]/g, '');

      if (nameAlpha === cleanAlpha || emailAlpha === cleanAlpha || cleanNameOnly === cleanAlpha) return true;
      if (cleanAlpha.length >= 4) {
        if (nameAlpha.includes(cleanAlpha) || cleanAlpha.includes(nameAlpha)) return true;
        if (cleanNameOnly.length >= 4 && (cleanNameOnly.includes(cleanAlpha) || cleanAlpha.includes(cleanNameOnly))) return true;
        if (emailAlpha.includes(cleanEmailPrefix) || cleanEmailPrefix.includes(emailAlpha)) return true;
      }
      return false;
    });

    return found;
  }

  public verifyPassword(userId: string, inputPassword: string): boolean {
    const user = this.profiles.find(p => p.id === userId);
    if (!user) return false;

    // 1. If user has created/set their password
    if (user.password && user.password === inputPassword.trim()) {
      return true;
    }

    const cleanPass = inputPassword.trim();

    // 2. Main Admin
    if (user.id === '180881' || user.email?.toLowerCase() === 'paruparvathish@gmail.com') {
      return cleanPass === '03May@2002@';
    }

    // 3. Predefined Leadership Accounts
    if (user.role === 'admin') {
      if (user.id === 'admin-hod' || user.email?.toLowerCase() === 'hod.cse@dsatm.edu.in' || user.email?.toLowerCase() === 'hodcse@dsatm.edu.in' || user.email?.toLowerCase() === 'vp@dsatm.edu.in') {
        return cleanPass === 'HOD@CSE#2026' || cleanPass === 'VP@DSATM#2026' || cleanPass === '9972634890' || cleanPass === (user.password || '');
      }
      if (user.id === 'admin-principal' || user.email?.toLowerCase() === 'principal@dsatm.edu.in') {
        return cleanPass === 'DSATM@PRIN#984' || cleanPass === (user.password || '');
      }
      // 5th semester industry experts always accept the default password `student`.
      if (isFifthSemIndustryAccount(user.id)) {
        return cleanPass === DEFAULT_INDUSTRY_PASSWORD || cleanPass === (user.password || '');
      }
      if (user.id?.startsWith('industry-') && user.password) {
        return cleanPass === user.password;
      }
      return cleanPass === (user.password || '');
    }

    // 4. Default credentials for regular students and faculty have been removed!
    return false;
  }

  public async updatePassword(userId: string, newPassword?: string): Promise<boolean> {
    const user = this.profiles.find(p =>
      p.id === userId ||
      p.email.toLowerCase() === userId.toLowerCase() ||
      (p.usn && p.usn.toLowerCase() === userId.toLowerCase())
    );
    if (user) {
      user.isFirstLogin = false;
      if (newPassword) {
        user.password = newPassword;
      }
      user.passwordUpdatedAt = new Date().toISOString();
      this.addAuditLog(user.id, user.name, user.role, 'Password Updated', 'UserProfile', user.id, { note: 'First-time credentials changed' });

      // Save locally to store
      this.save(true);

      // Save to permanent backup key in localStorage
      if (typeof window !== 'undefined') {
        try {
          const credsBackup = JSON.parse(localStorage.getItem('pbl_user_credentials_backup') || '{}');
          const backupRecord = { password: user.password, isFirstLogin: false, passwordUpdatedAt: user.passwordUpdatedAt };
          credsBackup[user.id] = backupRecord;
          if (user.usn) credsBackup[user.usn] = backupRecord;
          if (user.email) credsBackup[user.email] = backupRecord;
          if (user.phone) credsBackup[user.phone] = backupRecord;
          localStorage.setItem('pbl_user_credentials_backup', JSON.stringify(credsBackup));
        } catch (e) {
          console.error('Failed to write credentials backup:', e);
        }
      }

      // Sync across all cloud APIs
      await this.syncToSupabase();
      return true;
    }
    return false;
  }

  public getAllProfiles(): UserProfile[] { return this.profiles; }

  public getStudents(): UserProfile[] { return this.profiles.filter(p => p.role === 'student'); }

  public getFaculty(): UserProfile[] { return this.profiles.filter(p => p.role === 'faculty' || p.id === 'admin-hod'); }

  public createProfile(profile: Omit<UserProfile, 'id' | 'createdAt'>): UserProfile {
    const newProf: UserProfile = {
      ...profile,
      id: `user-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      createdAt: new Date().toISOString()
    };
    this.profiles.push(newProf);
    this.save();
    return newProf;
  }

  public updateProfile(id: string, updates: Partial<UserProfile>): UserProfile | null {
    const idx = this.profiles.findIndex(p => p.id === id);
    if (idx !== -1) {
      this.profiles[idx] = { ...this.profiles[idx], ...updates };
      this.save();
      return this.profiles[idx];
    }
    return null;
  }

  public deleteProfile(id: string): boolean {
    const idx = this.profiles.findIndex(p => p.id === id);
    if (idx !== -1) {
      this.profiles.splice(idx, 1);
      this.save();
      return true;
    }
    return false;
  }

  // --- Teams ---
  public getAllTeams(): Team[] { return this.teams; }

  public getTeamByStudentId(studentId: string, semester: 4 | 5 = 5): Team | undefined {
    if (!studentId) return undefined;
    const clean = studentId.trim().toLowerCase();
    const cleanUpper = studentId.trim().toUpperCase();

    const matchesMember = (m: UserProfile) => {
      return (
        m.id?.toLowerCase() === clean ||
        m.usn?.toUpperCase() === cleanUpper ||
        (m.email && m.email.toLowerCase() === clean) ||
        (cleanUpper.startsWith('1DT') && m.usn?.toUpperCase() === cleanUpper) ||
        (m.usn && cleanUpper.includes(m.usn.toUpperCase()))
      );
    };

    // Strictly prioritize 5th semester project by default, preventing accidental 4th sem mapping
    const semTeam = this.teams.find(t => (t.semester || 5) === semester && t.members?.some(matchesMember));
    if (semTeam) return semTeam;
    return this.teams.find(t => t.members?.some(matchesMember));
  }

  public getTeamsByGuideId(guideIdentifier: string, semester?: 4 | 5): Team[] {
    if (!guideIdentifier) return [];

    const guide = this.profiles.find(p =>
      p.id === guideIdentifier ||
      (p.email && p.email.toLowerCase() === guideIdentifier.toLowerCase()) ||
      (p.staffCode && p.staffCode.toLowerCase() === guideIdentifier.toLowerCase()) ||
      (p.name && p.name.toLowerCase() === guideIdentifier.toLowerCase())
    );

    const targetId = guide ? guide.id : guideIdentifier;
    const targetEmail = guide?.email?.toLowerCase() || (guideIdentifier.includes('@') ? guideIdentifier.toLowerCase() : undefined);
    const targetNorm = guide?.name ? normalizeName(guide.name) : normalizeName(guideIdentifier);

    return this.teams.filter(t => {
      if (semester && (t.semester || 5) !== semester) return false;

      const tEmail = (t.guideEmail || '').toLowerCase();
      const tNorm = t.guideName ? normalizeName(t.guideName) : '';

      // Strict email isolation: if both have emails and they differ, REJECT immediately
      if (targetEmail && tEmail && tEmail !== targetEmail) {
        return false;
      }

      // 1. Direct Email match (highest confidence and accuracy across devices)
      if (targetEmail && tEmail && tEmail === targetEmail) {
        return true;
      }

      // 2. Normalized Name exact match
      if (targetNorm && tNorm && targetNorm === tNorm) {
        return true;
      }

      // 3. Guide Name resolution to target faculty email
      if (targetEmail && t.guideName && getGuideEmail(t.guideName).toLowerCase() === targetEmail) {
        return true;
      }

      // Strict name isolation: if both have normalized names and they differ, reject
      if (targetNorm && tNorm && targetNorm !== tNorm) {
        return false;
      }

      // 4. ID match ONLY IF neither email nor normalized name conflicts
      if (t.guideId === targetId) {
        if (targetEmail && tEmail && tEmail !== targetEmail) return false;
        if (targetNorm && tNorm && targetNorm !== tNorm) return false;
        return true;
      }

      return false;
    });
  }

  public getSubmissionsForFaculty(guideIdentifier: string): Submission[] {
    const facultyTeams = this.getTeamsByGuideId(guideIdentifier);
    if (!facultyTeams || facultyTeams.length === 0) return [];

    const matchedSubs = new Map<string, Submission>();
    facultyTeams.forEach(t => {
      const subs = this.getSubmissionsForTeam(t.id);
      subs.forEach(s => matchedSubs.set(s.id, s));
    });

    return Array.from(matchedSubs.values());
  }

  public createTeam(teamData: Omit<Team, 'id' | 'createdAt'>): Team {
    const newTeam: Team = {
      ...teamData,
      id: `team-${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    this.teams.push(newTeam);
    this.save();
    return newTeam;
  }

  public updateTeam(id: string, updates: Partial<Team>): Team | null {
    const idx = this.teams.findIndex(t => t.id === id);
    if (idx !== -1) {
      this.teams[idx] = { ...this.teams[idx], ...updates };
      this.save();
      return this.teams[idx];
    }
    return null;
  }

  public updateTeamProjectDetails(teamId: string, title: string, description: string): { success: boolean; error?: string } {
    const deadline = this.deadlines.find(d => d.id === 'dl-003');
    if (deadline && new Date() > new Date(deadline.dueDate)) {
      return { success: false, error: `Updates rejected: The deadline passed on ${new Date(deadline.dueDate).toLocaleString()}. Editing locked.` };
    }

    const teamToUpdate = this.teams.find(t => t.id === teamId);
    if (!teamToUpdate) return { success: false, error: 'Team not found' };

    const DEFAULT_TITLE = 'To Be Decided (TBD)';
    if (teamToUpdate.projectTitle !== DEFAULT_TITLE && teamToUpdate.projectTitle.trim() !== '') {
      return { success: false, error: 'Updates rejected: Project details have already been filled by a team member and are now locked.' };
    }

    const team = this.updateTeam(teamId, { projectTitle: title, projectDescription: description });
    if (!team) return { success: false, error: 'Team not found' };

    return { success: true };
  }

  public async updateResearchPaperStatus(
    teamId: string,
    status: ResearchPaperStatus,
    proofName?: string,
    proofPath?: string
  ): Promise<{ success: boolean; error?: string; persisted?: boolean }> {
    const team = this.teams.find(t => t.id === teamId);
    if (!team) return { success: false, error: 'Team not found' };

    team.researchPaperStatus = status;
    if (proofName !== undefined) team.researchPaperProofName = proofName;
    if (proofPath !== undefined) team.researchPaperProofPath = proofPath;
    team.researchPaperUpdatedAt = new Date().toISOString();

    let persisted: boolean | undefined;
    if (typeof window !== 'undefined') {
      if (proofPath && proofPath.startsWith('data:')) {
        // A data URL belongs in IndexedDB, never in a shared record or a request body.
        saveFileToIdb(`proof_${teamId}`, proofPath).catch(() => {});
      }
      try {
        const res = await fetch('/api/teams', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            teamId,
            status,
            proofName,
            // The document travels through /api/teams/proof in parts; only its
            // reference is recorded here.
            proofPath: proofPath && proofPath.startsWith('data:') ? undefined : proofPath
          })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          persisted = false;
        } else {
          persisted = data?.persisted !== false;
        }
      } catch (err: any) {
        persisted = false;
      }
    }

    this.save(true);
    await this.syncToSupabase();
    return { success: true, persisted };
  }

  // --- Deadlines ---
  public getAllDeadlines(): Deadline[] { return this.deadlines; }

  public getDeadlineById(id: string): Deadline | undefined {
    return this.deadlines.find(d => d.id === id);
  }

  public getDeadlinesForStudent(section?: SectionCode): Deadline[] {
    const valid = this.deadlines.filter(d =>
      d.id !== 'dl-project-stmt' &&
      d.id !== 'dl-guide-meeting' &&
      !d.title.toLowerCase().includes('problem statement')
    );
    if (!section) return valid;
    return valid.filter(d =>
      !d.applicableSections || d.applicableSections.length === 0 || d.applicableSections.includes(section)
    );
  }

  public createDeadline(deadlineData: Omit<Deadline, 'id' | 'createdAt'>): Deadline {
    const newDeadline: Deadline = {
      ...deadlineData,
      id: `dl-${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    this.deadlines.push(newDeadline);
    this.save();
    return newDeadline;
  }

  public updateDeadline(id: string, updates: Partial<Deadline>): Deadline | null {
    const idx = this.deadlines.findIndex(d => d.id === id);
    if (idx !== -1) {
      this.deadlines[idx] = { ...this.deadlines[idx], ...updates };
      this.save();
      return this.deadlines[idx];
    }
    return null;
  }

  public deleteDeadline(id: string): boolean {
    const idx = this.deadlines.findIndex(d => d.id === id);
    if (idx !== -1) {
      this.deadlines.splice(idx, 1);
      this.save();
      return true;
    }
    return false;
  }

  // --- Submissions ---
  public getAllSubmissions(): Submission[] { return this.submissions; }

  public getSubmissionsForTeam(teamId: string): Submission[] {
    if (!teamId) return [];
    const team = this.teams.find(t => t.id === teamId);
    const cleanId = (id: string) => (id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const targetClean = cleanId(teamId);

    return this.submissions.filter(s => {
      // 1. Direct ID match
      if (s.teamId === teamId) return true;
      if (s.teamId && cleanId(s.teamId) === targetClean) return true;

      // 2. Normalized team-5-A-1 vs team-5-A-A1
      if (s.teamId && teamId) {
        const sMatch = s.teamId.match(/team-(\d)-([A-Za-z])-([A-Za-z0-9]+)/);
        const tMatch = teamId.match(/team-(\d)-([A-Za-z])-([A-Za-z0-9]+)/);
        if (sMatch && tMatch && sMatch[1] === tMatch[1] && sMatch[2].toUpperCase() === tMatch[2].toUpperCase()) {
          const sNum = sMatch[3].toUpperCase().replace(/^[A-Z]/, '');
          const tNum = tMatch[3].toUpperCase().replace(/^[A-Z]/, '');
          if (sNum && tNum && sNum === tNum) return true;
        }
      }

      // A submission that explicitly names a different team belongs to that team
      // only. Without this, a student who sits in a 4th-sem research-paper team
      // and a 5th-sem PBL team made the same document appear under both guides.
      if (s.teamId && s.teamId !== teamId) return false;

      // 3. Match by student USN or submitter belonging to this team
      if (team && team.members && team.members.length > 0) {
        if (s.studentUsn && team.members.some(m => m.usn && m.usn.toUpperCase() === s.studentUsn?.toUpperCase())) return true;
        if (s.submittedBy && team.members.some(m => m.id === s.submittedBy || (m.usn && s.submittedBy.toUpperCase().includes(m.usn.toUpperCase())))) return true;
      }

      // 4. Match by teamNumber and section
      if (team && s.teamNumber && s.section) {
        const sNum = s.teamNumber.toUpperCase().replace(/^[A-Z]/, '');
        const tNum = team.teamNumber.toUpperCase().replace(/^[A-Z]/, '');
        if (sNum === tNum && s.section.toUpperCase() === team.section.toUpperCase()) return true;
      }

      return false;
    });
  }

  /** The id a submission for this deadline/team already has, or the next one. */
  public submissionIdFor(deadlineId: string, teamId: string): string {
    const existing = this.submissions.find(s => s.deadlineId === deadlineId && s.teamId === teamId);
    return existing ? existing.id : `sub-${Date.now()}`;
  }

  /**
   * Records a submission. The document must already be on the server: the page
   * uploads every part first and passes the id the parts were stored under, so a
   * submission is only ever created for a file the server really has.
   */
  public submitDocument(
    deadlineId: string,
    teamId: string,
    submittedBy: string,
    fileName: string,
    fileType: string,
    fileSize: number,
    fileData?: string,
    remarks?: string,
    submissionId?: string
  ): { success: boolean; submission?: Submission; error?: string } {
    const deadline = this.deadlines.find(d => d.id === deadlineId);
    if (!deadline) {
      return { success: false, error: 'Deadline not found.' };
    }

    const now = new Date();
    const dueDate = new Date(deadline.dueDate);

    // Maximum file limit: 10MB
    if (fileSize > 10 * 1024 * 1024) {
      return {
        success: false,
        error: 'Upload rejected: the file is over the 10 MB limit. Compress the PDF and try again.'
      };
    }

    const team = this.teams.find(t => t.id === teamId);
    const student = this.profiles.find(p => p.id === submittedBy);
    const existingIdx = this.submissions.findIndex(s => s.deadlineId === deadlineId && s.teamId === teamId);

    const isLate = now > dueDate;
    const subId = submissionId || (existingIdx !== -1 ? this.submissions[existingIdx].id : `sub-${Date.now()}`);
    const newSub: Submission = {
      id: subId,
      deadlineId,
      deadlineTitle: deadline.title,
      teamId,
      teamNumber: team?.teamNumber,
      section: team?.section,
      projectTitle: team?.projectTitle,
      submittedBy,
      studentName: student?.name,
      studentUsn: student?.usn,
      fileName,
      // Reference only: the document is stored once and fetched on demand.
      filePath: fileData ? submissionFileUrl(subId) : `/storage/submissions/${fileName}`,
      fileType,
      fileSize,
      submissionTime: now.toISOString(),
      version: existingIdx !== -1 ? (this.submissions[existingIdx].version || 1) + 1 : 1,
      status: isLate ? 'late' : 'submitted',
      isLocked: true,
      remarks: remarks || undefined,
      aiSummary: `AI Summary generated for ${fileName}: Phase 1 Review Report for ${team?.projectTitle || 'project'}. Architecture and methodology submitted for faculty review.`,
      aiFeedback: {
        missingSections: [],
        strengths: ['Clear architectural flow', 'Well structured objectives', 'Clear division of work'],
        potentialIssues: ['Keep verification benchmarks ready for Review 2'],
        suggestedImprovements: ['Prepare live demonstration setup for lab review'],
        facultyQuestions: ['What are the expected response metrics under peak load?']
      }
    };

    if (existingIdx !== -1) {
      this.submissions[existingIdx] = newSub;
    } else {
      this.submissions.push(newSub);
    }

    // Safely persist full document data into IndexedDB and Cloud KV so it reflects across all devices
    if (fileData && typeof window !== 'undefined') {
      try {
        saveFileToIdb(newSub.id, fileData).catch(err => {
          console.warn('[Store] Could not cache file to IndexedDB:', err);
        });
      } catch (err) { }
    }

    // Direct cloud KV persistence for cross-device synchronization (laptops <-> mobile phones).
    // The document itself was uploaded (and hash-verified) before this record existed.
    saveCloudSubmission(newSub).catch(() => {});

    this.addAuditLog(
      submittedBy,
      student?.name || 'Student',
      'student',
      'Submitted & Locked Document',
      'Submission',
      newSub.id,
      { fileName, teamNumber: team?.teamNumber, deadlineTitle: deadline.title }
    );
    this.save();
    return { success: true, submission: newSub };
  }

  public updateSubmission(id: string, updates: Partial<Submission>): Submission | null {
    const idx = this.submissions.findIndex(s => s.id === id);
    if (idx !== -1) {
      this.submissions[idx] = { ...this.submissions[idx], ...updates };
      this.save();
      return this.submissions[idx];
    }
    return null;
  }

  public deleteSubmission(id: string): boolean {
    const idx = this.submissions.findIndex(s => s.id === id);
    if (idx !== -1) {
      const removed = this.submissions.splice(idx, 1)[0];
      this.addAuditLog('admin', 'Admin', 'admin', 'Deleted Submission', 'Submission', id, {
        teamNumber: removed.teamNumber,
        fileName: removed.fileName
      });
      this.save();
      return true;
    }
    return false;
  }

  public unlockSubmission(submissionId: string): boolean {
    const sub = this.submissions.find(s => s.id === submissionId);
    if (sub) {
      sub.isLocked = false;
      sub.status = 'reopened_submission';
      this.save();
      return true;
    }
    return false;
  }

  // --- Evaluations & Marks ---
  public getAllEvaluations(): Evaluation[] { return this.evaluations; }

  public getPublishedEvaluationsForTeam(teamId: string): Evaluation[] {
    return this.evaluations.filter(e => e.teamId === teamId && e.isPublished && !e.isAdminOnly);
  }

  /**
   * Evaluations for one student only. Every token may be a student id, USN or
   * email. A student never sees a teammate's marks.
   */
  public getStudentEvaluations(tokens: Array<string | undefined>, includeUnpublished = false): Evaluation[] {
    const idSet = new Set(
      tokens.filter((v): v is string => Boolean(v && v.trim())).map(v => v.trim().toLowerCase())
    );
    if (idSet.size === 0) return [];

    return this.evaluations.filter(e => {
      // Confidential Phase 2 industry marks are for the main administrator only.
      if (e.isAdminOnly) return false;
      if (!includeUnpublished && !e.isPublished) return false;
      const ids = [e.studentId, e.studentUsn]
        .filter((v): v is string => Boolean(v && v.trim()))
        .map(v => v.trim().toLowerCase());
      return ids.some(id => idSet.has(id));
    });
  }

  public getPublishedEvaluationsForStudent(studentIdOrUsn: string, teamId?: string, studentUsn?: string): Evaluation[] {
    // STRICT PRIVACY: Match only the specific student's own ID or USN.
    // NEVER match by teamId so a student never sees any teammate's marks.
    return this.getStudentEvaluations([studentIdOrUsn, studentUsn], false);
  }

  /** Lowercase identifiers (id, email, name) that can refer to one faculty member. */
  private facultyMatchKeys(faculty: { id?: string; email?: string; name?: string }): string[] {
    return Array.from(new Set(
      [faculty.id, faculty.email, faculty.name]
        .filter((v): v is string => Boolean(v && v.trim()))
        .map(v => v.trim().toLowerCase())
    ));
  }

  /** True when the evaluation was written by one of these identity keys. */
  private evaluationMadeByKeys(e: Evaluation, keys: string[]): boolean {
    if (!keys.length) return false;
    return [e.evaluatorId, e.evaluatorName].some(v => v && keys.includes(v.trim().toLowerCase()));
  }

  /** True when the evaluation belongs to this faculty: they made it, or they guide that team. */
  private evaluationBelongsToFaculty(e: Evaluation, keys: string[]): boolean {
    if (!keys.length) return false;
    // Confidential industry Phase 2 marks belong to their industry expert, never
    // to the faculty guide of the team, so they never lock or block guide marks.
    if (e.isAdminOnly) return false;
    if (this.evaluationMadeByKeys(e, keys)) return true;
    const team = this.teams.find(t => t.id === e.teamId);
    return Boolean(team && [team.guideId, team.guideEmail, team.guideName].some(v => v && keys.includes(v.trim().toLowerCase())));
  }

  /** True after the faculty has finalized and locked their marks. */
  public hasLockedMarksForFaculty(faculty: { id?: string; email?: string; name?: string }): boolean {
    const keys = this.facultyMatchKeys(faculty);
    if (!keys.length) return false;
    return this.evaluations.some(e => normalizeEvaluationLock(e).isLocked && this.evaluationBelongsToFaculty(e, keys));
  }

  /**
   * Finalizes and locks all marks of this faculty across every team they grade.
   * Drafts become published, and locked marks can no longer be changed.
   * Returns the number of evaluations that were locked.
   */
  public lockFacultyEvaluations(faculty: { id?: string; email?: string; name?: string }): number {
    const keys = this.facultyMatchKeys(faculty);
    if (!keys.length) return 0;
    const guideIdentifier = faculty.id || faculty.email || faculty.name || '';
    const teamIds = new Set(
      this.getTeamsByGuideId(guideIdentifier)
        .filter(t => (t.semester || 5) === 5)
        .map(t => t.id)
    );
    const now = new Date().toISOString();
    let lockedCount = 0;

    this.evaluations = this.evaluations.map(e => {
      if (e.isLocked || e.isAdminOnly) return e;
      if (!teamIds.has(e.teamId) && !this.evaluationBelongsToFaculty(e, keys)) return e;
      lockedCount += 1;
      return {
        ...e,
        isPublished: true,
        isLocked: true,
        lockedAt: now,
        lockedBy: faculty.id || faculty.email || '',
        lockedByName: faculty.name || '',
      };
    });

    if (lockedCount > 0) {
      this.addAuditLog(
        faculty.id || 'faculty',
        faculty.name || 'Faculty',
        'faculty',
        'Finalized and Locked Marks',
        'Evaluation',
        faculty.id || '',
        { lockedCount, teamCount: teamIds.size }
      );
      this.save();
    }
    return lockedCount;
  }

  public saveEvaluation(evalData: Omit<Evaluation, 'id' | 'evaluatedAt'>): Evaluation {
    const existingIdx = this.evaluations.findIndex(e =>
      e.deadlineId === evalData.deadlineId &&
      e.teamId === evalData.teamId &&
      ((evalData.evaluationType === 'team') || (e.studentId === evalData.studentId))
    );

    // Finalized and locked marks can never be changed or extended.
    if (existingIdx !== -1 && normalizeEvaluationLock(this.evaluations[existingIdx]).isLocked) {
      throw new Error('Marks are finalized and locked. They cannot be changed.');
    }
    if (evalData.isAdminOnly) {
      // Industry Phase 2 marks lock per team for that industry expert only.
      const keys = this.facultyMatchKeys({ id: evalData.evaluatorId, name: evalData.evaluatorName });
      const teamLocked = this.evaluations.some(
        e => e.isAdminOnly && e.teamId === evalData.teamId && this.evaluationMadeByKeys(e, keys) && normalizeEvaluationLock(e).isLocked
      );
      if (teamLocked) {
        throw new Error('Marks are finalized and locked. They cannot be changed.');
      }
    } else if (this.hasLockedMarksForFaculty({ id: evalData.evaluatorId, name: evalData.evaluatorName })) {
      throw new Error('Marks are finalized and locked. They cannot be changed.');
    }

    const updatedObj: Evaluation = {
      ...evalData,
      id: existingIdx !== -1 ? this.evaluations[existingIdx].id : `eval-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      evaluatedAt: new Date().toISOString()
    };

    if (existingIdx !== -1) {
      this.evaluations[existingIdx] = updatedObj;
    } else {
      this.evaluations.push(updatedObj);
    }

    this.addAuditLog(evalData.evaluatorId, evalData.evaluatorName || 'Faculty', 'faculty', 'Saved Evaluation', 'Evaluation', updatedObj.id, { teamId: evalData.teamId, totalMarks: evalData.totalMarks });
    this.save();
    return updatedObj;
  }

  /** Confidential Phase 2 marks entered by industry experts. */
  public getPhase2Evaluations(teamId?: string): Evaluation[] {
    return this.evaluations.filter(e => e.isAdminOnly && (!teamId || e.teamId === teamId));
  }

  /** True after this industry expert finalized and locked their Phase 2 marks for the team. */
  public isPhase2LockedForTeam(evaluator: { id?: string; email?: string; name?: string }, teamId: string): boolean {
    const keys = this.facultyMatchKeys(evaluator);
    if (!keys.length || !teamId) return false;
    return this.evaluations.some(
      e => e.isAdminOnly && e.teamId === teamId && this.evaluationMadeByKeys(e, keys) && normalizeEvaluationLock(e).isLocked
    );
  }

  /**
   * Finalizes and locks this expert's Phase 2 marks for one team. Locked marks
   * stay hidden from students and faculty and can no longer be changed.
   */
  public lockPhase2EvaluationsForTeam(evaluator: { id?: string; email?: string; name?: string }, teamId: string): number {
    const keys = this.facultyMatchKeys(evaluator);
    if (!keys.length || !teamId) return 0;
    const now = new Date().toISOString();
    let lockedCount = 0;

    this.evaluations = this.evaluations.map(e => {
      if (!e.isAdminOnly || e.teamId !== teamId || e.isLocked) return e;
      if (!this.evaluationMadeByKeys(e, keys)) return e;
      lockedCount += 1;
      return {
        ...e,
        isPublished: false,
        isLocked: true,
        lockedAt: now,
        lockedBy: evaluator.id || evaluator.email || '',
        lockedByName: evaluator.name || '',
      };
    });

    if (lockedCount > 0) {
      this.addAuditLog(
        evaluator.id || 'industry',
        evaluator.name || 'Industry Expert',
        'admin',
        'Finalized and Locked Phase 2 Marks',
        'Evaluation',
        evaluator.id || '',
        { lockedCount, teamId }
      );
      this.save();
    }
    return lockedCount;
  }

  // --- Guide Meetings ---
  public getAllMeetings(): GuideMeeting[] { return this.guideMeetings; }

  /**
   * One guide meeting per 5th semester project group, spread over 8–11 December
   * 2026, so every guide and every student has the session on their calendar.
   * Idempotent: a group that already has the meeting is left untouched.
   */
  private ensureFinalGuideMeetings(): GuideMeeting[] {
    const added: GuideMeeting[] = [];
    this.teams
      .filter((team) => (team.semester || 5) === 5 && Boolean(team.id))
      .forEach((team, index) => {
        const id = finalGuideMeetingId(team.id);
        const exists = this.guideMeetings.some(
          (meeting) =>
            meeting.id === id ||
            (meeting.teamId === team.id && meeting.title === GUIDE_MEETING_TITLE)
        );
        if (exists) return;
        const meeting = buildFinalGuideMeeting(team, index);
        this.guideMeetings.push(meeting);
        added.push(meeting);
      });
    return added;
  }

  /**
   * Creates the closing Phase I milestones and uploads only the records that
   * are new. A whole-store upload here would push a stale cached copy of the
   * profiles and teams over the newer records other devices already saved.
   */
  private applyClosingMilestones(): void {
    const knownDeadlineIds = new Set(this.deadlines.map((deadline) => deadline.id));
    this.deadlines = withRequiredMilestones(this.deadlines);
    const addedDeadlines = this.deadlines.filter((deadline) => !knownDeadlineIds.has(deadline.id));
    const addedMeetings = this.ensureFinalGuideMeetings();

    if (addedDeadlines.length === 0 && addedMeetings.length === 0) return;

    this.save(true);
    if (typeof window !== 'undefined') {
      this.syncTargeted('deadlines', addedDeadlines);
      this.syncTargeted('guideMeetings', addedMeetings);
    }
  }

  public getMeetingsForTeam(teamId: string): GuideMeeting[] {
    return this.guideMeetings.filter(m => m.teamId === teamId);
  }

  public getMeetingsForFaculty(facultyId: string): GuideMeeting[] {
    const key = (facultyId || '').trim().toLowerCase();
    if (!key) return [];
    // Different pages identify a guide by id, email or name, and a meeting may
    // have been stored with any of them, so every form has to resolve here.
    const profile = this.profiles.find(
      (p) =>
        p.id === facultyId ||
        (p.email || '').toLowerCase() === key ||
        (p.name || '').toLowerCase() === key
    );
    const keys = new Set(
      [key, (profile?.id || '').toLowerCase(), (profile?.email || '').toLowerCase()].filter(Boolean)
    );
    const name = profile?.name;
    return this.guideMeetings.filter((meeting) => {
      if (keys.has((meeting.facultyId || '').toLowerCase())) return true;
      return Boolean(name && meeting.facultyName === name);
    });
  }

  public createMeeting(meetingData: Omit<GuideMeeting, 'id' | 'createdAt'>): GuideMeeting {
    const newMeeting: GuideMeeting = {
      ...meetingData,
      id: `m-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      createdAt: new Date().toISOString()
    };
    this.guideMeetings.push(newMeeting);
    this.save();
    return newMeeting;
  }

  // --- Notifications ---
  public getNotificationsForUser(userId: string): NotificationItem[] {
    return this.notifications.filter(n => n.userId === userId).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public markNotificationRead(id: string) {
    const notif = this.notifications.find(n => n.id === id);
    if (notif) {
      notif.isRead = true;
      // Local only, then one small targeted request: this change does not
      // justify uploading the whole store.
      this.save(true);
      this.syncTargeted('notifications', [notif]);
    }
  }

  /**
   * Sends only the records that changed. /api/db merges by id, so a one-record
   * payload is safe and avoids a whole-store upload.
   */
  public async syncTargeted(
    kind: 'notifications' | 'teams' | 'evaluations' | 'submissions' | 'deadlines' | 'guideMeetings',
    items: any[]
  ) {
    if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
    try {
      const encoded = await encodeJsonBody(JSON.stringify({ [kind]: items }));
      await fetch('/api/db', { method: 'POST', headers: encoded.headers, body: encoded.body });
    } catch {
      // The change is already local; the next full sync will carry it.
    }
  }

  // --- Audit Logs ---
  public getAuditLogs(): AuditLogItem[] {
    return this.auditLogs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /**
   * Records an audit entry locally and sends that single entry to the server.
   *
   * `save(true)` keeps the change local on purpose: a full `save()` would POST the
   * entire store (~0.5 MB of profiles, teams, deadlines, evaluations, meetings and
   * audit logs) to /api/db, which is far too much traffic for one audit line.
   * The entry itself travels in one small request to /api/audit/log and keeps its
   * local id so the server can skip an id it already stored.
   */
  public addAuditLog(userId: string, userName: string, userRole: string, action: string, entityType: string, entityId?: string, details?: Record<string, any>): AuditLogItem {
    const log: AuditLogItem = {
      id: `audit-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      userId,
      userName,
      userRole,
      action,
      entityType,
      entityId,
      details,
      createdAt: new Date().toISOString()
    };
    this.auditLogs.unshift(log);
    this.save(true);
    this.uploadAuditLog(log);
    return log;
  }

  /**
   * Sends exactly one audit entry to the server. Browser-only: in a server runtime
   * the owning API route persists its own entries.
   */
  public uploadAuditLog(log: AuditLogItem): void {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    try {
      fetch('/api/audit/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(log),
        keepalive: true
      }).catch(() => {});
    } catch {}
  }
}

export const store = new PBLStore();
