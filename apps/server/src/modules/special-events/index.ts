import { defineModule } from "../module.js";
import { specialEventRoutes } from "./routes.js";

export {
  assertEventBookingInterval,
  eventDto,
  eventForService,
  eventInstants,
} from "./service.js";

export const specialEventsModule = defineModule({
  name: "special-events",
  routes: specialEventRoutes,
});
