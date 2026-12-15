import { ProjectTrustStore } from "../../src/core/trust-manager.ts";

const [profile, root, cwd] = process.argv.slice(2);
process.stdout.write(String(new ProjectTrustStore(profile).allowsSavedProject(root, cwd)));
