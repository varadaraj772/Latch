import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
import "./styles.css";

/** A link such as /recovery.html#stripe opens that section. */
function openLinked() {
  const section = document.getElementById(location.hash.slice(1));
  if (!(section instanceof HTMLDetailsElement)) return;
  section.open = true;
  section.scrollIntoView();
}
addEventListener("hashchange", openLinked);
openLinked();
