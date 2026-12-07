'use client';

import React from 'react';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { ProjectCopilot } from '@/components/ai/project-copilot';

export default function FacultyAiCopilotPage() {
  return (
    <DashboardLayout>
      <ProjectCopilot audience="faculty" />
    </DashboardLayout>
  );
}
