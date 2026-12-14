import { it } from "vitest";
import { cases, exerciseResponses } from "./stock-responses-fixture.ts";

it.each(cases)("stock Responses parent and inherited boundary: %j", exerciseResponses);
