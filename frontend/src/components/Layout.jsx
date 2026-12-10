import { Outlet } from 'react-router-dom'
import Header from './Header'
import Footer from './Footer'
import ScrollToTop from './ScrollToTop'
import WhatsAppCTA from './WhatsAppCTA'
import Seo from './Seo'

export default function Layout() {
  return <><Seo /><ScrollToTop /><Header /><main><Outlet /></main><Footer /><WhatsAppCTA /></>
}
