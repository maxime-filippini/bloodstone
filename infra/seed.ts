import type { BloodstoneClient } from "@bloodstone/api";
import { seed, type Registration } from "@bloodstone/catalog";

/** Sends a registration to the endpoint for its kind. */
const registerThrough =
  ({ catalog }: BloodstoneClient) =>
  (registration: Registration) => {
    switch (registration._tag) {
      case "provider":
        return catalog.registerProvider({ payload: registration.provider });
      case "market":
        return catalog.registerMarket({ payload: registration.market });
      case "route":
        return catalog.registerRoute({ payload: registration.route });
      case "assets":
        return catalog.registerAssets({ payload: { assets: registration.assets } });
      case "portfolio":
        return catalog.registerPortfolio({ payload: registration.portfolio });
    }
  };

/** Loads the synthetic universe over HTTP. Loading it again changes nothing. */
export const seedOverHttp = (client: BloodstoneClient) => seed(registerThrough(client));
