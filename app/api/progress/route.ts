import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { AutogradingConfig, TestResult, ProgressData } from "@/types";
import { withAxiom, AxiomRequest } from "next-axiom";
import { createLogger, serializeError } from "@/lib/logger";

// 🛑 FORCE DYNAMIC: Completely disables Next.js server-side caching for this entire route
export const dynamic = "force-dynamic";

// Strict shapes for GitHub's various API responses
interface GitHubFileContent {
  content: string;
}
interface GitHubCommit {
  sha: string;
}
interface GitHubWorkflowRuns {
  total_count: number;
  workflow_runs: { id: number }[];
}
interface GitHubJobs {
  jobs: { id: number; name: string }[];
}

// The Generic Response Wrapper
interface GitHubResponse<T> {
  ok: boolean;
  status: number;
  data: T;
  rateLimitRemaining: string | null;
}

// The Generic Fetch Wrapper
async function fetchGitHub<T>(
  url: string,
  token: string,
  logger: ReturnType<typeof createLogger>,
  asText = false,
  retries = 3
): Promise<GitHubResponse<T>> {
  for (let i = 0; i < retries; i++) {
    try {
      const response = await fetch(`https://api.github.com/${url}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store", // EXPLICITLY DISABLE FETCH CACHE
      });

      const remaining = response.headers.get("x-ratelimit-remaining");
      const limit = response.headers.get("x-ratelimit-limit");

      // Log the interaction
      logger.info("GitHub API Interaction", {
        url,
        remaining,
        limit,
        status: response.status,
      });

      // If GitHub is actively rate limiting us (403 or 429), don't retry, just fail gracefully
      if (response.status === 403 || response.status === 429) {
        logger.warn("GitHub Rate Limit Hit", { url, remaining });
        // Cast null to T only for explicit failure states
        return {
          ok: false,
          status: response.status,
          data: null as unknown as T,
          rateLimitRemaining: remaining,
        };
      }

      const data = asText ? await response.text() : await response.json();

      return {
        ok: response.ok,
        status: response.status,
        data: data as T,
        rateLimitRemaining: remaining,
      };
    } catch (err: unknown) {
      // If it's the last retry, throw the error so the main catch block can log it
      if (i === retries - 1) {
        logger.error("GitHub API fetch failed permanently", {
          url,
          attempt: i + 1,
          ...serializeError(err),
        });
        throw err;
      }
      // Otherwise, wait before retrying (500ms, then 1000ms)
      const waitTime = 500 * (i + 1);

      logger.warn("Network drop. Retrying GitHub API...", {
        url,
        attempt: i + 1,
        waitTime,
      });
      await new Promise((res) => setTimeout(res, waitTime));
    }
  }
  throw new Error("Fetch failed after retries");
}

function createPendingScorecard(
  autogradingData: AutogradingConfig,
  statusMsg?: string,
  commitHash?: string
): ProgressData {
  const results: TestResult[] = autogradingData.tests.map((test) => ({
    test: test.name,
    earned: 0,
    max: test.points,
    status: "pending",
  }));
  const totalMax = results.reduce((acc, curr) => acc + curr.max, 0);

  const finalCommit = commitHash ? commitHash.substring(0, 7) : "";

  return {
    results,
    totalEarned: 0,
    totalMax,
    commit: finalCommit,
    workflowStatus: statusMsg,
  };
}

export const POST = withAxiom(async (req: AxiomRequest) => {
  const startTime = Date.now();
  let repoPath = "unknown";

  const logger = createLogger(req);

  try {
    const token = await getToken({ req: req as any });
    if (!token || !token.accessToken) {
      logger.warn("Unauthorized poll attempt");
      await req.log.flush();
      return NextResponse.json(
        { error: "Unauthorized. Please log in." },
        { status: 401 }
      );
    }

    const githubToken = token.accessToken as string;
    const body = await req.json();
    repoPath = body.repoPath as string;

    if (!repoPath)
      return NextResponse.json({ error: "Missing repoPath" }, { status: 400 });

    // SECURITY FIX: Strict format validation (Prevents SSRF)
    const repoRegex = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;
    if (!repoRegex.test(repoPath)) {
      logger.warn("Invalid repository format provided", { repoPath });
      await req.log.flush();
      return NextResponse.json(
        { error: "Invalid repository format" },
        { status: 400 }
      );
    }

    logger.info("Starting log extraction pipeline", { repoPath });

    // 1. Fetch Source of Truth & Rate Limit (If this fails, they haven't even accepted the assignment properly)
    const fileRes = await fetchGitHub<GitHubFileContent>(
      `repos/${repoPath}/contents/.github/classroom/autograding.json`,
      githubToken,
      logger
    );
    const currentRateLimit = fileRes.rateLimitRemaining || "Unknown";

    if (!fileRes.ok) {
      // Case A: Token expired or revoked
      if (fileRes.status === 401) {
        logger.warn("GitHub token expired or unauthorized", { repoPath });
        await req.log.flush();
        return NextResponse.json(
          { error: "GitHub session expired. Please sign out and reconnect." },
          { status: 401 }
        );
      }
      // Case B: GitHub Rate Limiting
      if (fileRes.status === 403 || fileRes.status === 429) {
        logger.warn("GitHub API Rate Limit Hit", {
          repoPath,
          rateLimitRemaining: currentRateLimit,
        });
        await req.log.flush();
        return NextResponse.json(
          { error: "GitHub API rate limit exceeded. Please wait." },
          { status: 429 }
        );
      }
      // Case C: The file ACTUALLY does not exist
      if (fileRes.status === 404) {
        logger.warn("Exit: No autograding.json found (True 404)", { repoPath });
        await req.log.flush();
        return NextResponse.json(
          { error: "No autograding.json found." },
          { status: 404 }
        );
      }

      // Case D: Generic Fallback
      return NextResponse.json(
        { error: `GitHub API Error: ${fileRes.status}` },
        { status: fileRes.status }
      );
    }

    if (!fileRes.data || !fileRes.data.content) {
      return NextResponse.json(
        { error: "Malformed autograding file." },
        { status: 500 }
      );
    }

    const autogradingData: AutogradingConfig = JSON.parse(
      Buffer.from(fileRes.data.content, "base64").toString("utf-8")
    );

    // 2. Check for Commits (Catches completely empty repos)
    const commitRes = await fetchGitHub<GitHubCommit[]>(
      `repos/${repoPath}/commits`,
      githubToken,
      logger
    );
    if (!commitRes.ok || !commitRes.data || commitRes.data.length === 0) {
      logger.info("Exit: Pending scorecard returned", {
        repoPath,
        state: "No commits yet",
        rateLimitRemaining: currentRateLimit,
      });
      await req.log.flush();
      return NextResponse.json(
        createPendingScorecard(autogradingData, "No commits yet")
      );
    }

    const latestCommit = commitRes.data[0].sha;

    // 3. Check for Workflow Runs
    const runsRes = await fetchGitHub<GitHubWorkflowRuns>(
      `repos/${repoPath}/actions/runs?head_sha=${latestCommit}`,
      githubToken,
      logger
    );
    if (!runsRes.ok || !runsRes.data || runsRes.data.total_count === 0) {
      logger.info("Exit: Pending scorecard returned", {
        repoPath,
        state: "Action Pending",
        rateLimitRemaining: currentRateLimit,
      });
      await req.log.flush();
      return NextResponse.json(
        createPendingScorecard(autogradingData, "Pending", latestCommit)
      );
    }
    const runId = runsRes.data.workflow_runs[0].id;

    // 4. Get Autograding Job
    const jobsRes = await fetchGitHub<GitHubJobs>(
      `repos/${repoPath}/actions/runs/${runId}/jobs`,
      githubToken,
      logger
    );
    const autogradingJob = jobsRes.data?.jobs?.find((j) =>
      j.name.toLowerCase().includes("autograding")
    );
    if (!autogradingJob) {
      logger.info("Exit: Pending scorecard returned", {
        repoPath,
        state: "Job queued",
        rateLimitRemaining: currentRateLimit,
      });
      await req.log.flush();
      return NextResponse.json(
        createPendingScorecard(autogradingData, "Job queued", latestCommit)
      );
    }

    // 5. Download Raw Logs
    const logRes = await fetchGitHub<string>(
      `repos/${repoPath}/actions/jobs/${autogradingJob.id}/logs`,
      githubToken,
      logger,
      true
    );
    if (!logRes.ok || !logRes.data) {
      logger.info("Exit: Pending scorecard returned", {
        repoPath,
        state: "Waiting for S3 logs",
        rateLimitRemaining: currentRateLimit,
      });
      await req.log.flush();
      return NextResponse.json(
        createPendingScorecard(
          autogradingData,
          "Waiting for logs...",
          latestCommit
        )
      );
    }

    const rawLog = logRes.data;

    // 6. Parse and Calculate
    const results: TestResult[] = autogradingData.tests.map((test) => {
      const passed =
        rawLog.includes(`✅  ${test.name}`) ||
        rawLog.includes(`✅ ${test.name}`);
      const failed =
        rawLog.includes(`❌  ${test.name}`) ||
        rawLog.includes(`❌ ${test.name}`);
      return {
        test: test.name,
        earned: passed ? test.points : 0,
        max: test.points,
        status: passed ? "passed" : failed ? "failed" : "pending",
      };
    });

    const totalEarned = results.reduce((acc, curr) => acc + curr.earned, 0);
    const totalMax = results.reduce((acc, curr) => acc + curr.max, 0);
    const executionTime = Date.now() - startTime;

    // Log successful completion with performance metrics and rate limits
    logger.info("Log extraction successful", {
      repoPath,
      executionTimeMs: executionTime,
      score: `${totalEarned}/${totalMax}`,
      rateLimitRemaining: currentRateLimit,
    });

    // Flush to ensure transmission before edge shutdown
    await req.log.flush();

    const responseData: ProgressData = {
      results,
      totalEarned,
      totalMax,
      commit: latestCommit.substring(0, 7),
    };
    return NextResponse.json(responseData);
  } catch (error: unknown) {
    logger.error("Critical failure during log extraction", {
      repoPath,
      ...serializeError(error), // Safely serialize the error
    });
    await req.log.flush();
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    );
  }
});
