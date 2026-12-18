/// <reference path="../pb_data/types.d.ts" />

// Editors may update project content, but only the owner may change owner or
// membership relations.
onRecordUpdateRequest(
  (e) => {
    if (e.hasSuperuserAuth()) return e.next();

    const original = e.record.original();
    const authId = e.auth ? e.auth.id : "";
    if (original.getString("owner") !== authId) {
      e.record.set("owner", original.getString("owner"));
      e.record.set("members", original.get("members"));
      e.record.set("viewers", original.get("viewers"));
    }

    return e.next();
  },
  "projects",
);

// Redeems an invite code for the signed-in user: adds them to the project's
// editors (`members`) or `viewers` relation. Owners redeeming their own code
// are a no-op.
routerAdd(
  "POST",
  "/api/inkwell/redeem-invite",
  (e) => {
    const body = new DynamicModel({ code: "" });
    e.bindBody(body);
    const code = String(body.code || "").trim().toLowerCase();
    if (!code) {
      throw new BadRequestError("Invite code is required.");
    }

    let invite;
    try {
      invite = e.app.findFirstRecordByData("project_invites", "code", code);
    } catch {
      throw new NotFoundError("Invite code not found.");
    }

    let project;
    try {
      project = e.app.findRecordById("projects", invite.getString("project"));
    } catch {
      throw new NotFoundError("The project for this invite no longer exists.");
    }

    const authId = e.auth.id;
    const isOwner = project.getString("owner") === authId;
    const role = invite.getString("role") === "viewer" ? "viewer" : "editor";

    if (!isOwner) {
      const field = role === "viewer" ? "viewers" : "members";
      const ids = project.getStringSlice(field);
      if (ids.indexOf(authId) === -1) {
        e.app.runInTransaction((txApp) => {
          const fresh = txApp.findRecordById("projects", project.id);
          fresh.set(field + "+", authId);
          txApp.save(fresh);
        });
      }
    }

    return e.json(200, {
      projectId: project.id,
      name: project.getString("name"),
      role: isOwner ? "owner" : role,
    });
  },
  $apis.requireAuth("users"),
);
