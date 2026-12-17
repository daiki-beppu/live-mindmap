import { Layer } from "effect";
import { ServerFetch } from "../src/app/serverRequest.ts";

export const fakeServerFetchLayer = (send: typeof ServerFetch.Service) => Layer.succeed(ServerFetch, send);
