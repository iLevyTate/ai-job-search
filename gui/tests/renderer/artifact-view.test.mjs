import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import {
  artifactRequestPath,
  createArtifactViewState,
  groupArtifactsByTurn,
  moveArtifactSelection,
  renderArtifactView,
  requestArtifactConfirm,
} from "../../public/src/artifact-view.js";

function document() {
  return new Window({ url: "http://127.0.0.1/" }).document;
}

const artifacts = [
  { id: "a1", turnId: "t1", relativePath: "cv/one.tex", kind: "created", previewKind: "text" },
  { id: "a2", turnId: "t1", relativePath: "cover.html", kind: "created", previewKind: "html" },
  { id: "a3", turnId: "t2", relativePath: "report.pdf", kind: "modified", previewKind: "pdf" },
];

test("artifacts group by turn and render empty, loading, and error states", () => {
  assert.deepEqual(groupArtifactsByTurn(artifacts).map((group) => [group.turnId, group.items.length]), [
    ["t1", 2],
    ["t2", 1],
  ]);
  const root = document().createElement("section");
  renderArtifactView(root, createArtifactViewState({ status: "empty" }));
  assert.equal(root.querySelector("[data-state='empty'] h2").textContent, "No generated files yet");
  renderArtifactView(root, createArtifactViewState({ status: "loading" }));
  assert.equal(root.querySelector("[data-state='loading']").textContent.includes("Loading"), true);
  renderArtifactView(root, createArtifactViewState({ status: "error", error: "Nope" }));
  assert.equal(root.querySelector("[data-state='error'] p").textContent, "Nope");
  renderArtifactView(root, createArtifactViewState({ artifacts }));
  assert.equal(root.querySelector("[data-artifact-id='a1']").tabIndex, 0);
});

test("preview selection uses sandbox for HTML and never injects HTML into the desk document", () => {
  const root = document().createElement("section");
  renderArtifactView(root, createArtifactViewState({
    artifacts,
    selectedId: "a2",
    preview: { kind: "html", src: "/artifacts/a2/preview", relativePath: "cover.html" },
  }));
  const frame = root.querySelector("iframe.artifact-html");
  assert.equal(frame.getAttribute("sandbox"), "allow-same-origin");
  assert.equal(frame.getAttribute("src"), "/artifacts/a2/preview");
  assert.equal(root.innerHTML.includes("<p>unsafe"), false);

  renderArtifactView(root, createArtifactViewState({
    artifacts,
    selectedId: "a3",
    preview: { kind: "pdf", src: "/artifacts/a3/preview" },
  }));
  assert.ok(root.querySelector("iframe.artifact-pdf"));

  renderArtifactView(root, createArtifactViewState({
    artifacts,
    selectedId: "a1",
    preview: { kind: "text", text: "hello" },
  }));
  assert.equal(root.querySelector(".artifact-text").textContent, "hello");

  renderArtifactView(root, createArtifactViewState({
    artifacts,
    selectedId: "a1",
    preview: { kind: "image", src: "/artifacts/a1/preview", relativePath: "shot.png" },
  }));
  assert.equal(root.querySelector("img.artifact-image").getAttribute("src"), "/artifacts/a1/preview");
});

test("Open and Reveal require confirmation and arrow keys move selection", () => {
  const root = document().createElement("section");
  let state = createArtifactViewState({ artifacts, selectedId: "a1" });
  state = requestArtifactConfirm(state, "open");
  renderArtifactView(root, state);
  assert.equal(root.querySelector("[data-confirm='yes']").textContent, "Continue");
  assert.equal(root.querySelector(".artifact-confirm").dataset.confirm, "open");
  state = requestArtifactConfirm(state, "reveal");
  assert.equal(state.confirm.action, "reveal");
  state = moveArtifactSelection(state, 1);
  assert.equal(state.selectedId, "a2");
  renderArtifactView(root, state);
  const selected = root.querySelector("[aria-selected='true']");
  assert.equal(selected.dataset.artifactId, "a2");
  assert.equal(selected.tabIndex, 0);
});

test("the file list groups each reply so the listbox holds only options and groups", () => {
  const doc = document();
  const root = doc.createElement("section");
  renderArtifactView(root, createArtifactViewState({ artifacts, selectedId: "a1" }));
  const list = root.querySelector(".artifact-list");
  assert.equal(list.getAttribute("role"), "listbox");
  for (const child of list.children) {
    assert.equal(child.getAttribute("role"), "group", "a listbox child must be a group, not a loose heading");
  }
  assert.deepEqual([...list.children].map((group) => group.getAttribute("aria-label")), ["Reply 1", "Reply 2"]);
  assert.equal(list.querySelectorAll("[data-artifact-id]").length, 3);
});

test("artifact requests reject URL and traversal input", () => {
  assert.equal(artifactRequestPath("artifact_123-ab", "preview"), "/artifacts/artifact_123-ab/preview");
  for (const id of ["//evil.example", "../secret", "a?x=1", "a#x", "a/b", "", null]) {
    assert.throws(() => artifactRequestPath(id, "preview"), /identifier/);
  }
  assert.throws(() => artifactRequestPath("a1", "../open"), /action/);
});
