import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { GitHubRepoResponse, ClassroomRepo } from "@/types";
import { withAxiom, AxiomRequest } from "next-axiom";
import { createLogger, serializeError } from "@/lib/logger";

// 🛑 FORCE DYNAMIC: Never cache the user's repository list
export const dynamic = "force-dynamic";

export const GET = withAxiom(async (req: AxiomRequest) => {
  const logger = createLogger(req);

  try {
    const token = await getToken({ req });

    if (!token || !token.accessToken) {
      logger.warn("Unauthorized repo fetch attempt");
      await req.log.flush();
      return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
    }

    const githubToken = token.accessToken as string;

    const response = await fetch(
      "https://api.github.com/user/repos?affiliation=collaborator,organization_member&sort=updated&per_page=100",
      {
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: "application/vnd.github.v3+json",
        },
        cache: "no-store",
      }
    );

    if (!response.ok) {
      if (response.status === 401) {
        logger.warn("GitHub API Token Expired", { status: response.status });
        await req.log.flush();
        return NextResponse.json(
          { error: "GitHub session expired. Please sign out and reconnect." },
          { status: 401 }
        );
      }
      if (response.status === 403 || response.status === 429) {
        logger.warn("GitHub API Rate Limit Hit", { status: response.status });
        await req.log.flush();
        return NextResponse.json(
          { error: "GitHub API rate limit exceeded. Please wait." },
          { status: 429 }
        );
      }

      logger.error("GitHub API Error", { status: response.status });
      await req.log.flush();

      return NextResponse.json(
        { error: `GitHub API Error: ${response.status}` },
        { status: response.status }
      );
    }

    const repos: GitHubRepoResponse[] = await response.json();
    const orgPrefix = process.env.GITHUB_ORG!.toLowerCase() + "/";

    const classroomRepos: ClassroomRepo[] = repos
      .filter((repo) => repo.full_name.toLowerCase().startsWith(orgPrefix))
      .map((repo) => ({
        id: repo.id,
        name: repo.name,
        fullName: repo.full_name,
        url: repo.html_url,
        updatedAt: repo.updated_at,
      }));

    logger.info("Repos fetched successfully", { count: classroomRepos.length });
    await req.log.flush();

    return NextResponse.json({ repos: classroomRepos });
  } catch (error: unknown) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    logger.error("Repository Fetch Error", serializeError(error));
    await req.log.flush();
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
});
