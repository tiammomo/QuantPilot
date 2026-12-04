import { NextResponse } from 'next/server';
import { requireAction } from '@/lib/auth/action';
import { AuthorizationError } from '@/lib/auth/authorization';
import { authErrorResponse } from '@/lib/auth/http';
import { projectRouteAction } from '@/lib/auth/project-route-action';
import { pushProjectToGitHub } from '@/lib/services/github';

interface RouteContext {
  params: Promise<{ project_id: string }>;
}

export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const { project_id } = await params;
    await requireAction({
      headers: _request.headers,
      action: projectRouteAction('deploy', _request.method),
      projectId: project_id,
    });
    await pushProjectToGitHub(project_id);
    return NextResponse.json({ success: true, message: 'Changes pushed to GitHub' });
  } catch (error) {
    if (error instanceof AuthorizationError) return authErrorResponse(error);
    console.error('[API] Failed to push to GitHub:', error);
    const rawStatus =
      error instanceof Error && 'status' in error && typeof (error as { status?: unknown }).status === 'number'
        ? (error as { status: number }).status
        : 500;
    const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    const message =
      status === 401
        ? 'GitHub token is missing or unauthorized'
        : status === 404
        ? 'GitHub repository is not connected'
        : 'Unable to push changes to GitHub. Check repository connection and try again.';
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to push to GitHub',
        message,
      },
      { status },
    );
  }
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
