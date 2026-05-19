// Shared sticky-comment helper used by subms-action-diff, subms-action-diff-aggregate, and
// subms-action-drift. Loaded via actions/github-script's `require()` path:
//
//   - uses: actions/github-script@v7
//     with:
//       script: |
//         const post = require('${{ github.action_path }}/../_shared/post-sticky-comment.js');
//         await post({ github, context, bodyPath: 'subms-diff.md', marker: '<my-marker>' });
//
// Finds an existing PR comment whose body contains `marker` and updates it;
// otherwise creates a new one. Keeps the PR thread clean across re-runs and
// force-pushes. Honours CODEOWNERS-style mentions when the caller supplies
// a `mentions` array (e.g. derived from the offending stage's source file
// owner) - they're appended to the body's footer.

"use strict";

const fs = require("node:fs");

/**
 * @param {object}   opts
 * @param {object}   opts.github        actions/github-script `github` client
 * @param {object}   opts.context       actions/github-script `context`
 * @param {string}   opts.bodyPath      path to the markdown file to post
 * @param {string}   opts.marker        opaque tag that uniquely identifies the comment family
 * @param {string[]} [opts.mentions]    optional `@user` / `@team` mentions appended below the body
 * @param {boolean}  [opts.dryRun]      when true, only logs the intended action
 * @returns {Promise<{ id: number | null, action: 'created' | 'updated' | 'skipped' }>}
 */
module.exports = async function postStickyComment(opts) {
  const { github, context, bodyPath, marker, mentions = [], dryRun = false } = opts;
  if (!fs.existsSync(bodyPath)) {
    console.log(`post-sticky-comment: ${bodyPath} not found, skipping.`);
    return { id: null, action: "skipped" };
  }
  let body = fs.readFileSync(bodyPath, "utf8");
  if (mentions.length > 0) {
    const cleaned = mentions
      .filter(Boolean)
      .map((m) => (m.startsWith("@") ? m : `@${m}`))
      .join(" ");
    body += `\n\n_Notify_: ${cleaned}\n`;
  }
  if (!body.includes(marker)) {
    body = `<!-- ${marker} -->\n${body}`;
  }

  if (!context.issue.number) {
    console.log("post-sticky-comment: not in a PR context; skipping.");
    return { id: null, action: "skipped" };
  }

  if (dryRun) {
    console.log(`post-sticky-comment[dry-run]: would post to PR #${context.issue.number}`);
    return { id: null, action: "skipped" };
  }

  // listComments paginates at 100/page; for PR threads in normal projects
  // one page is enough, but iterate just in case.
  let existing = null;
  for await (const res of github.paginate.iterator(github.rest.issues.listComments, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: context.issue.number,
    per_page: 100,
  })) {
    const hit = res.data.find((c) => c.body && c.body.includes(marker));
    if (hit) { existing = hit; break; }
  }

  if (existing) {
    await github.rest.issues.updateComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      comment_id: existing.id,
      body,
    });
    return { id: existing.id, action: "updated" };
  }
  const { data: created } = await github.rest.issues.createComment({
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: context.issue.number,
    body,
  });
  return { id: created.id, action: "created" };
};
