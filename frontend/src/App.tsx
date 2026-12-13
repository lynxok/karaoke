import { OrganizerConsole } from "./components/OrganizerConsole";
import { TvScreen } from "./components/TvScreen";

export function App() {
  const isTvMode = new URLSearchParams(window.location.search).get("tv") === "1";
  return isTvMode ? <TvScreen /> : <OrganizerConsole />;
}

export default App;
