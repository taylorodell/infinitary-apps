import { describe, expect, it, onTestFinished } from "vitest";
import {
  original as publishedHead,
  publishedStory,
  repaired,
  storyFixture,
} from "../../../tests/helpers/savedStory";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { taskProtocolFixture } from "../../../tests/helpers/taskProtocol";
import { otherChangeRepoId } from "../storage/changeProjection";
import { saveNewRepo } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { seedTask } from "./seedTask";
import { TaskProtocol } from "./taskProtocol";

function forkTask(host = "github.com") {
  const fixture = taskProtocolFixture();
  const { db, tasks } = fixture;
  const origin = `https://${host}/contributor/project.git`;
  const branch = "docs-update";
  const id = "guide";

  const repo = saveNewRepo(
    db,
    {
      setupKind: "clone",
      id: "fork",
      name: "Project",
      path: "/fleet/project",
      origin,
      delivery: "direct-pr",
    },
    [{ host, kind: "github" }],
  );
  seedTask(tasks, { id, title: "Update the guide", repoId: "fork", status: "idle", branch });
  const url = `https://${host}/contributor/project/pull/2`;
  return { ...fixture, repo, origin, branch, id, url };
}

// The task record binds a request to its destination even if a review carries the same number.
describe("fork request identity in the task record", () => {
  // A finishing offer names the request shown, not whichever same-number request is selected later.
  it.each(["github.com", "forge.example.org"])(
    "keeps a GitLab review separate from a fork offer with the same number on %s",
    (host) => {
      const { db, tasks, repo, cards, origin, branch, id, url } = forkTask(host);
      const headSha = publishedHead;
      const docs = seedProject(db, {
        id: "docs",
        name: "Guide",
        path: "/fleet/guide",
        origin: "https://gitlab.com/examples/guide.git",
        delivery: "direct-pr",
      });
      const protocol = new TaskProtocol({
        tasks,
        repos: { get: (key) => [repo, docs].find((item) => item.id === key) },
        cards: { listOpen: () => cards, snapshot: () => cards },
        broadcastEvent: () => {},
        emit: () => {},
      });
      onTestFinished(() => protocol.dispose());
      const other = {
        id: "docs-review",
        repoId: "docs",
        kind: "gitlab" as const,
        host: "gitlab.com",
        owner: "examples",
        name: "guide",
        number: 2,
        headSha,
        base: "main",
        branch: "docs",
        method: "squash" as const,
        title: "Update guide",
        at: 1,
      };
      const destination = { repoId: "fork", origin, branch };
      const offer = {
        cardId: "finish",
        offerId: "offer",
        headSha,
        shownFor: 2,
        at: 2,
        destination,
      };
      seedDelivery(tasks, id, {
        mode: "direct-pr",
        prNumber: 1780,
        prUrl: `https://${host}/examples/project/pull/1780`,
        mergeReviews: [other],
      });
      seedDelivery(tasks, id, {
        publicationOrigin: origin,
        prNumber: 2,
        prUrl: url,
        headSha,
        completionOffers: [offer],
      });
      cards.push({
        id: offer.cardId,
        offerId: offer.offerId,
        taskId: id,
        author: "crewmate",
        priority: 1,
        title: "Merge the guide",
        meta: "",
        body: "",
        status: "ready",
        createdAt: 2,
        actions: [
          { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
        ],
      });
      const closes = () =>
        protocol
          .detail(id)
          .delivery?.pullRequests?.filter((row) => row.closes)
          .map((row) => row.url);
      expect.soft(tasks.changeFor(id)?.handle).toMatchObject({ number: 2, url });
      expect.soft(closes()).toEqual([url]);
      seedDelivery(tasks, id, {
        checkTarget: other,
        prUrl: "https://gitlab.com/examples/guide/-/merge_requests/2",
      });
      expect.soft(closes()).toEqual([]);
      seedDelivery(tasks, id, {
        checkTarget: undefined,
        prUrl: url,
        completionOffers: [{ ...offer, destination: { ...destination, branch: other.branch } }],
      });
      expect.soft(closes()).toEqual([]);
      seedDelivery(tasks, id, { completionOffers: [{ ...offer, destination: undefined }] });
      expect.soft(closes()).toEqual([]);
    },
  );

  // Done-close excludes the project's batch request unless the selected or newest review is elsewhere.
  it("uses the selected review before the newest review when excluding the local batch", () => {
    const { tasks, id } = forkTask();
    const batch = {
      id: "batch",
      kind: "github" as const,
      host: "github.com",
      owner: "contributor",
      name: "project",
      branch: "inf/batch",
      base: "main",
      number: 2,
      method: "squash" as const,
      headSha: repaired,
      title: "Batch",
      at: 2,
    };
    const foreign = { ...batch, id: "docs", repoId: "docs", name: "guide", branch: "guide", at: 1 };
    const project = (checkTarget?: typeof batch) => {
      const record = tasks.get(id);
      if (!record) throw new Error("Missing fork task");
      return otherChangeRepoId(
        { ...record, delivery: { mode: "direct-pr", mergeReviews: [foreign, batch], checkTarget } },
        2,
      );
    };
    expect.soft(project(batch)).toBeUndefined();
    expect.soft(project()).toBeUndefined();
    expect.soft(project(foreign)).toBe("docs");
  });

  it("keeps the fork story, offer and approval with one change after a newer own review", () => {
    const { tasks, origin, branch, id, url } = forkTask();
    const other = {
      id: "original-docs",
      kind: "github" as const,
      host: "github.com",
      owner: "examples",
      name: "project",
      number: 2,
      headSha: repaired,
      base: "main",
      branch: "docs",
      method: "squash" as const,
      title: "Update documentation",
      at: 1,
    };
    const upstreamUrl = "https://github.com/examples/project/pull/2";

    seedDelivery(tasks, id, {
      mode: "direct-pr",
      publicationOrigin: origin,
      prNumber: 2,
      prUrl: url,
      headSha: repaired,
    });
    seedDelivery(tasks, id, { mergeReviews: [other], checkTarget: other, prUrl: upstreamUrl });
    const own = {
      ...other,
      id: "fork-review",
      owner: "contributor",
      branch,
      at: 4,
    };
    const story = {
      ...storyFixture(),
      taskId: id,
      head: own.headSha,
      destination: {
        host: own.host,
        projectId: 42,
        fullName: "contributor/project",
        visibility: "public" as const,
      },
    };
    const target = {
      ...standingApproval().target,
      repoId: "fork",
      owner: own.owner,
      name: own.name,
      prNumber: 2,
      branch: own.branch,
    };
    const offer = {
      cardId: "fork",
      offerId: "guide",
      headSha: publishedHead,
      prNumber: 2,
      at: 4,
      destination: { repoId: "fork", origin, branch: own.branch },
    };
    tasks.delivery.selectOwnChange(id, { number: 2, url, headSha: repaired, base: "main" });
    tasks.delivery.recordPermissionRecords(id, {
      mergeReviews: [own, other],
      completionOffers: [offer],
      mergeAuthorization: standingApproval({ target, approvedHead: own.headSha }),
    });
    tasks.delivery.recordChangeEvidence(id, {
      presentation: {
        branch: own.branch,
        revisions: [story],
        receipts: [],
        published: publishedStory(story, 2),
      },
    });
    expect.soft(tasks.changesFor(id)).toHaveLength(2);
    const versions = tasks.changeFor(id)?.versions;
    expect.soft(versions?.some((v) => v.head === offer.headSha)).toBe(true);
    expect.soft(versions?.find((v) => v.head === own.headSha)).toMatchObject({
      story: { published: { number: 2 } },
      consent: { click: { authorization: "approval-1" } },
    });
    expect
      .soft(
        tasks
          .changesFor(id)
          .find((row) => row.handle?.url === upstreamUrl)
          ?.versions.every((v) => !v.consent && !v.story),
      )
      .toBe(true);
  });
});
