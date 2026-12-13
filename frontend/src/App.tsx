import { GuestRequest } from "./components/GuestRequest";
import { OrganizerConsole } from "./components/OrganizerConsole";
import { PinGate } from "./components/PinGate";
import { TvScreen } from "./components/TvScreen";

export function App() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("tv") === "1") return <TvScreen />;
  if (params.get("pedir") === "1") return <GuestRequest />;
  return (
    <PinGate>
      <OrganizerConsole />
    </PinGate>
  );
}

export default App;
