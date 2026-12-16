// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const dir = new URL("./", import.meta.url);
const config = JSON.parse(await readFile(new URL("config.json", dir), "utf8"));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log("fetch: no GITHUB_TOKEN set, skipping. Cards will use sample data.");
  process.exit(0);
}

const query = `query ($login: String!, $after: String) {
  user(login: $login) {
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        stargazerCount
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
  }
}`;

async function gql(variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`GitHub API: ${JSON.stringify(json.errors ?? json)}`);
  return json.data.user;
}

let user;
let after = null;
const repos = [];
do {
  user = await gql({ login: config.username, after });
  repos.push(...user.repositories.nodes);
  after = user.repositories.pageInfo.hasNextPage ? user.repositories.pageInfo.endCursor : null;
} while (after);

const languages = {};
for (const repo of repos) {
  for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
}

const levels = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const cc = user.contributionsCollection;
const data = {
  fetchedAt: new Date().toISOString(),
  stats: {
    commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: user.repositories.totalCount,
    followers: user.followers.totalCount,
  },
  languages,
  calendar: {
    total: cc.contributionCalendar.totalContributions,
    days: cc.contributionCalendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: levels[d.contributionLevel] ?? 0 })),
    ),
  },
};

await mkdir(new URL("data/", dir), { recursive: true });
await writeFile(new URL("data/github.json", dir), `${JSON.stringify(data, null, 2)}\n`);
console.log(`fetch: saved ${data.calendar.days.length} days, ${repos.length} repos.`);
