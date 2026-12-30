/**
 * GET  /api/admin/github/tags  - Get latest version tag
 * POST /api/admin/github/tags  - Create and push a new tag
 */

import { checkAdminPermission } from '@/lib/adminAuth';
import { notifyBotRelease, type BotReleaseNotifyResult } from '@/lib/services/botReleaseNotify';
import { createGithubSyncService } from '@/lib/services/githubSync';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 30;

const MAX_TAG_MESSAGE_LENGTH = 200;

export async function GET() {
  try {
    const authResult = await checkAdminPermission();
    if (!authResult.authorized) {
      return authResult.response ?? NextResponse.json({ error: '未授权' }, { status: 403 });
    }

    const githubService = createGithubSyncService();
    const [latestTag, latestCommit] = await Promise.all([
      githubService.getLatestVersionTag(),
      githubService.getLatestCommitInfo(),
    ]);

    return NextResponse.json({ success: true, latestTag, latestCommit });
  } catch (error) {
    console.error('[Tags] GET error:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : '获取 Tag 失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await checkAdminPermission();
    if (!authResult.authorized) {
      return authResult.response ?? NextResponse.json({ error: '未授权' }, { status: 403 });
    }

    const { tagName, message, notifyGroup = true } = await request.json() as {
      tagName: string;
      message?: string;
      notifyGroup?: boolean;
    };

    if (!tagName || typeof tagName !== 'string') {
      return NextResponse.json(
        { success: false, error: 'tagName 不能为空' },
        { status: 400 }
      );
    }

    if (!/^v\d+\.\d+\.\d+$/.test(tagName)) {
      return NextResponse.json(
        { success: false, error: 'Tag 格式必须为 v[x.x.x]，例如 v1.0.0' },
        { status: 400 }
      );
    }

    if (message !== undefined && (typeof message !== 'string' || message.length > MAX_TAG_MESSAGE_LENGTH)) {
      return NextResponse.json(
        { success: false, error: 'Tag message 格式错误或过长' },
        { status: 400 }
      );
    }

    if (typeof notifyGroup !== 'boolean') {
      return NextResponse.json(
        { success: false, error: 'notifyGroup 必须为布尔值' },
        { status: 400 }
      );
    }

    const trimmedMessage = message?.trim() || undefined;
    const githubService = createGithubSyncService();

    const [previousTag, targetSha] = await Promise.all([
      githubService.getLatestVersionTag().catch((error) => {
        console.warn('[Tags] Failed to fetch previous tag before push:', error);
        return null;
      }),
      githubService.getLatestCommitSha(),
    ]);

    await githubService.createAndPushTag(
      tagName,
      trimmedMessage || `Release ${tagName}`,
      targetSha
    );

    const releaseUrl = githubService.getReleaseUrl(tagName);
    console.log(`[Tags] Created and pushed tag: ${tagName}`);

    let notification: BotReleaseNotifyResult;
    if (notifyGroup) {
      let commits: string[] = [];
      let contributors: string[] = [];
      try {
        const summary = await githubService.getReleaseSummarySinceTag(previousTag, targetSha);
        commits = summary.commits;
        contributors = summary.contributors;
      } catch (summaryError) {
        console.warn('[Tags] Failed to collect commits for release notification:', summaryError);
      }

      const operator = authResult.user?.nickname || authResult.user?.name || null;
      notification = await notifyBotRelease({
        tagName,
        previousTag,
        releaseUrl,
        message: trimmedMessage,
        commits,
        contributors,
        operator,
        source: 'manual_tag',
      });
      if (!notification.sent) {
        console.warn(`[Tags] Bot release notification not sent (${notification.status}): ${notification.reason || 'unknown'}`);
      }
    } else {
      notification = {
        sent: false,
        status: 'skipped',
        reason: '未开启群公告通知',
      };
    }

    return NextResponse.json({ success: true, tagName, releaseUrl, notification });
  } catch (error) {
    console.error('[Tags] POST error:', error);
    const msg = error instanceof Error ? error.message : '发布 Tag 失败';
    // 422 = tag already exists
    const status = (error as { status?: number }).status === 422 ? 409 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
