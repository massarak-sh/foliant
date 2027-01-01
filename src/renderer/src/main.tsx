import { createRoot } from 'react-dom/client'
import '@fontsource/eb-garamond/400.css'
import '@fontsource/eb-garamond/400-italic.css'
import '@fontsource/eb-garamond/700.css'
import '@fontsource/eb-garamond/700-italic.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import './styles/app.css'
import { App } from './App'
import { QuickRefWindow } from './components/QuickRef'
import { runPrintPage } from './printPage'
import { startTheme } from './theme'

// The same page also serves the small quick-reference windows (#quickref?project=…&id=…).
const hash = window.location.hash
const q = hash.startsWith('#quickref?') ? new URLSearchParams(hash.slice('#quickref?'.length)) : null
// …and the hidden window that prints PDFs (#print?job=…).
if (hash.startsWith('#print?')) {
  void runPrintPage(new URLSearchParams(hash.slice('#print?'.length)).get('job') ?? '')
} else {
  startTheme(!q)
  createRoot(document.getElementById('root')!).render(
    q ? <QuickRefWindow projectPath={q.get('project') ?? ''} initialId={q.get('id') ?? ''} /> : <App />
  )
}
