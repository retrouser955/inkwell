/// <reference path="../pb_data/types.d.ts" />

// Cloud projects, per-project roles, and invite codes (Phase 2).
//
// Projects store the latest `.inkwell` snapshot and gallery thumbnail as
// protected files. Owners and editors can update content; owners manage
// membership and delete projects; viewers are read-only.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("users");

    // Tighten first-time sign-up from the Phase 1 open create rule to OAuth2
    // requests only. Signed-in users may view profiles so project members can
    // be expanded; email visibility stays false and auth fields remain hidden.
    users.createRule = '@request.context = "oauth2"';
    users.listRule = "@request.auth.id != ''";
    users.viewRule = "@request.auth.id != ''";
    app.save(users);

    const memberRule =
      "owner = @request.auth.id || members.id ?= @request.auth.id || viewers.id ?= @request.auth.id";

    const projects = new Collection({
      type: "base",
      name: "projects",
      listRule: memberRule,
      viewRule: memberRule,
      createRule: "@request.auth.id != '' && owner = @request.auth.id",
      updateRule:
        "owner = @request.auth.id || members.id ?= @request.auth.id",
      deleteRule: "owner = @request.auth.id",
      fields: [
        {
          name: "name",
          type: "text",
          required: true,
          max: 120,
        },
        {
          name: "width",
          type: "number",
          required: true,
        },
        {
          name: "height",
          type: "number",
          required: true,
        },
        {
          name: "owner",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: users.id,
          cascadeDelete: true,
        },
        {
          name: "members",
          type: "relation",
          maxSelect: 100,
          collectionId: users.id,
        },
        {
          name: "viewers",
          type: "relation",
          maxSelect: 100,
          collectionId: users.id,
        },
        {
          name: "snapshot",
          type: "file",
          maxSelect: 1,
          maxSize: 536870912,
          protected: true,
        },
        {
          name: "thumbnail",
          type: "file",
          maxSelect: 1,
          maxSize: 5242880,
          mimeTypes: ["image/png"],
          protected: true,
        },
        {
          name: "created",
          type: "autodate",
          onCreate: true,
          onUpdate: false,
        },
        {
          name: "updated",
          type: "autodate",
          onCreate: true,
          onUpdate: true,
        },
      ],
      indexes: ["CREATE INDEX `idx_projects_owner` ON `projects` (`owner`)"],
    });
    app.save(projects);

    const invites = new Collection({
      type: "base",
      name: "project_invites",
      listRule: "project.owner = @request.auth.id",
      viewRule: "project.owner = @request.auth.id",
      createRule:
        "@request.auth.id != '' && project.owner = @request.auth.id && role != ''",
      updateRule: null,
      deleteRule: "project.owner = @request.auth.id",
      fields: [
        {
          name: "project",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: projects.id,
          cascadeDelete: true,
        },
        {
          name: "role",
          type: "select",
          required: true,
          maxSelect: 1,
          values: ["editor", "viewer"],
        },
        {
          name: "code",
          type: "text",
          required: true,
          min: 8,
          max: 64,
        },
        {
          name: "created",
          type: "autodate",
          onCreate: true,
          onUpdate: false,
        },
      ],
      indexes: [
        "CREATE UNIQUE INDEX `idx_project_invites_code` ON `project_invites` (`code`)",
      ],
    });
    app.save(invites);
  },
  (app) => {
    for (const name of ["project_invites", "projects"]) {
      try {
        app.delete(app.findCollectionByNameOrId(name));
      } catch {
        // Collection was already removed.
      }
    }
  },
);
