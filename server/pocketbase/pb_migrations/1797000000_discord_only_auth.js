/// <reference path="../pb_data/types.d.ts" />

// Configures the `users` collection for Discord-only authentication.
//
// Credentials are read from the environment so nothing secret is committed:
//   DISCORD_CLIENT_ID
//   DISCORD_CLIENT_SECRET
migrate(
  (app) => {
    const clientId = $os.getenv("DISCORD_CLIENT_ID");
    const clientSecret = $os.getenv("DISCORD_CLIENT_SECRET");

    if (!clientId || !clientSecret) {
      throw new Error(
        "DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET must be set before running this migration.",
      );
    }

    let collection;
    try {
      collection = app.findCollectionByNameOrId("users");
    } catch {
      collection = new Collection({ type: "auth", name: "users" });
    }

    function ensureTextField(name, max) {
      if (!collection.fields.getByName(name)) {
        collection.fields.add(new TextField({ name, max }));
      }
    }

    ensureTextField("name", 100);
    ensureTextField("discordUsername", 100);
    ensureTextField("avatarURL", 500);

    collection.listRule = "id = @request.auth.id";
    collection.viewRule = "id = @request.auth.id";
    // PocketBase runs OAuth2 first-time sign-up through the record create
    // endpoint, which refuses when createRule is null. The empty rule matches
    // PocketBase's own default users collection; password/OTP auth stay off,
    // so such records still cannot sign in without Discord.
    collection.createRule = "";
    collection.updateRule = "id = @request.auth.id";
    collection.deleteRule = "id = @request.auth.id";
    collection.authRule = "";

    // Discord is the only allowed sign-in method.
    collection.passwordAuth = { enabled: false };
    collection.otp = { enabled: false };
    collection.mfa = { enabled: false };
    collection.oauth2 = {
      enabled: true,
      providers: [
        {
          name: "discord",
          displayName: "Discord",
          clientId,
          clientSecret,
        },
      ],
      mappedFields: {
        id: "",
        name: "name",
        username: "discordUsername",
        avatarURL: "avatarURL",
      },
    };

    app.save(collection);
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId("users"));
    } catch {
      // Collection was already removed.
    }
  },
);
