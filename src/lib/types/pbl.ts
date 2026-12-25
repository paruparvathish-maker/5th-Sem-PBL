export type UserRole = 'student' | 'faculty' | 'admin';

export type SectionCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  usn?: string;
  role: UserRole;
  section?: SectionCode;
  phone?: string;
  staffCode?: string;
  password?: string;
  isFirstLogin: boolean;
  isActivated?: boolean;
  activationToken?: string;
  activationExpiresAt?: string;
  passwordUpdatedAt?: string;
  createdAt: string;
}

export type ResearchPaperStatus = 'submitted' | 'accepted' | 'presented' | 'published' | 'rejected';

export interface Team {
  id: string;
  teamNumber: string; // e.g. 'A1', 'B3'
  section: SectionCode;
  semester?: 4 | 5;
  projectTitle: string;
  projectDescription: string;
  guideId: string;
  guideName?: string;
  guideEmail?: string;
  members?: UserProfile[];
  createdAt: string;

  // 4th Semester Research Paper Tracking
  researchPaperStatus?: ResearchPaperStatus;
  researchPaperProofPath?: string;
  researchPaperProofName?: string;
  researchPaperUpdatedAt?: string;
  // Set when a proof was removed on purpose, so older cached copies on other
  // devices cannot upload it again.
  researchPaperProofClearedAt?: string;

  // Industry Expert Mapping
  industryExpertId?: string;
  industryExpertName?: string;
  industryExpertEmail?: string;
}

export type DeadlineType = 'meeting' | 'review' | 'submission';
export type DeadlineStatus = 'upcoming' | 'open' | 'submitted' | 'deadline_passed' | 'evaluated';

export interface Deadline {
  id: string;
  title: string;
  description: string;
  deadlineType: DeadlineType;
  dueDate: string; // ISO string
  applicableSections?: SectionCode[];
  submissionRequired: boolean;
  status: DeadlineStatus;
  createdBy: string;
  createdAt: string;
}

export interface Submission {
  id: string;
  deadlineId: string;
  deadlineTitle?: string;
  teamId: string;
  teamNumber?: string;
  section?: string;
  projectTitle?: string;
  submittedBy: string;
  studentName?: string;
  studentUsn?: string;
  fileName: string;
  filePath: string;
  fileData?: string;
  fileType: string;
  fileSize: number;
  submissionTime: string;
  version: number;
  status: 'submitted' | 'late' | 'reopened_submission';
  isLocked?: boolean;
  remarks?: string;
  aiSummary?: string;
  aiFeedback?: {
    missingSections?: string[];
    strengths?: string[];
    potentialIssues?: string[];
    suggestedImprovements?: string[];
    facultyQuestions?: string[];
  };
}

export interface EvaluationCriterion {
  criterion: string;
  maxMarks: number;
  marksObtained: number;
  comments?: string;
}

export interface Evaluation {
  id: string;
  deadlineId: string;
  deadlineTitle?: string;
  teamId: string;
  teamNumber?: string;
  evaluatorId: string;
  evaluatorName?: string;
  evaluationType: 'team' | 'individual';
  studentId?: string;
  studentName?: string;
  studentUsn?: string;
  criteriaScores: EvaluationCriterion[];
  totalMarks: number;
  maxTotalMarks: number;
  facultyComments: string;
  isPublished: boolean;
  /** Set when the faculty finalizes and locks their marks. Locked marks cannot be changed. */
  isLocked?: boolean;
  lockedAt?: string;
  lockedBy?: string;
  lockedByName?: string;
  /** Set when the administrator unlocks marks. A later unlock overrides the lock. */
  unlockedAt?: string;
  /**
   * Confidential Phase 2 marks entered by an industry expert. Visible only to
   * the main administrator; hidden from students and faculty guides.
   */
  isAdminOnly?: boolean;
  evaluatedAt: string;
}

export interface GuideMeeting {
  id: string;
  title: string;
  facultyId: string;
  facultyName?: string;
  teamId: string;
  teamNumber?: string;
  projectTitle?: string;
  meetingDate: string;
  location: string;
  agenda: string;
  status: 'scheduled' | 'completed' | 'cancelled';
  facultyNotes?: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  message: string;
  link?: string;
  isRead: boolean;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  userId: string;
  userName?: string;
  userRole?: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: Record<string, any>;
  createdAt: string;
}

export interface RAGChunk {
  id: string;
  submissionId: string;
  teamId: string;
  content: string;
  metadata: {
    fileName: string;
    section?: string;
    pageNumber?: number;
  };
  score?: number;
}
