'use client';

import React from 'react';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { ProjectCopilot } from '@/components/ai/project-copilot';

export default function StudentAiAssistantPage() {
  return (
    <DashboardLayout>
      <ProjectCopilot audience="student" />
    </DashboardLayout>
  );
}
