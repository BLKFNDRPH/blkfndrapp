import { permanentRedirect } from "next/navigation";

// Freighter was renamed Varial on 2026-10-29. Old links to the guide keep working.
export default function FreighterGuideMoved() {
  permanentRedirect("/campaign/varial");
}
