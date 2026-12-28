import { unstable_rethrow } from "next/navigation";
import { NETWORK_ERROR } from "./ui";

// Runs a server action; a request that never reaches the server comes back as an error message.
export async function orNetworkError<T>(run: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await run();
  } catch (error) {
    unstable_rethrow(error); // redirect() works by throwing
    return { error: NETWORK_ERROR };
  }
}
