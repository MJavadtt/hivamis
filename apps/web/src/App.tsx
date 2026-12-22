import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { ADMIN_PERMISSIONS, Shell } from './components/Shell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Button, LoadingBlock } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Home from './pages/Home';
import Forms from './pages/Forms';
import Quality from './pages/Quality';
import Admin from './pages/Admin';
import Rules from './pages/Rules';
import Onboarding from './pages/Onboarding';
import Assistant from './pages/Assistant';
import { ProjectDetail, ProjectsList } from './pages/Projects';
import ProjectUpdates from './pages/ProjectUpdates';
import SystemUpdates from './pages/SystemUpdates';
import TaskAccountability from './pages/TaskAccountability';
import AccountMonitor from './pages/AccountMonitor';
import MyHistory from './pages/MyHistory';
import FollowUps from './pages/FollowUps';
import { CompaniesList, CompanyDetail, LeadsList, OpportunitiesList, OpportunityDetail } from './pages/Crm';
import { CustomerJourney, NewCustomer } from './pages/SalesJourney';
import { AccountDesk, AccountJourney } from './pages/AccountJourney';
import { OperationsDesk } from './pages/OperationsDesk';
import { CommercialDesk } from './pages/CommercialDesk';
import { OohJourney } from './pages/OohJourney';
import Drafts from './pages/Drafts';
import { DraftProvider } from './lib/drafts';
import { BriefDetail, BriefsList, ProposalDetail, ProposalsList } from './pages/Sales';
import {
  ChangeDetail, ChangesList, TaskDetail, TasksList, Traffic, WorkOrderDetail, WorkOrdersList,
} from './pages/Operations';
import { ContractDetail, ContractsList, Finance } from './pages/Commercial';
import { tr } from './i18n';
import { HivaLogo } from './components/Brand';

// Reports pulls in the charting library; loading it on demand keeps first paint light.
const Reports = lazy(() => import('./pages/Reports'));
const MyWork = lazy(() => import('./pages/MyWork'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Delegations = lazy(() => import('./pages/Delegations'));
const Memory = lazy(() => import('./pages/Memory'));
const Me = lazy(() => import('./pages/Me'));
const PeopleDirectory = lazy(() => import('./pages/People').then((m) => ({ default: m.PeopleDirectory })));
const PersonPage = lazy(() => import('./pages/People').then((m) => ({ default: m.PersonPage })));
// The phone's three loops (roadmap #49): a screen of its own, without the desktop shell.
const Mobile = lazy(() => import('./pages/Mobile'));
const Chat = lazy(() => import('./pages/Chat'));
const ChatOversight = lazy(() => import('./pages/ChatOversight'));
const Install = lazy(() => import('./pages/Install'));
const Bookings = lazy(() => import('./pages/Bookings'));
const BookingPage = lazy(() => import('./pages/Bookings').then((m) => ({ default: m.BookingPage })));
const TelegramApp = lazy(() => import('./pages/TelegramApp'));
const BookingAdmin = lazy(() => import('./pages/BookingAdmin'));
const Reception = lazy(() => import('./pages/Reception'));
// ADR-103: venues, deployment projects and rentals.
const SitesHome = lazy(() => import('./pages/sites/Home'));
const SiteVenues = lazy(() => import('./pages/sites/Venues'));
const SiteProjects = lazy(() => import('./pages/sites/Projects'));
const SiteRentals = lazy(() => import('./pages/sites/Rentals'));
const SiteReminders = lazy(() => import('./pages/sites/Messages'));
const SiteReports = lazy(() => import('./pages/sites/Reports'));
const SiteExcel = lazy(() => import('./pages/sites/Excel'));
const SiteSettings = lazy(() => import('./pages/sites/Settings'));
const MetroHome = lazy(() => import('./pages/metro/Home'));
const MetroLine = lazy(() => import('./pages/metro/Line'));
const MetroBookings = lazy(() => import('./pages/metro/Bookings'));
const MetroReports = lazy(() => import('./pages/metro/Reports'));
const DataReview = lazy(() => import('./pages/DataReview'));

/** Renders `element` only when the user holds `permission` (or any of `anyOf`); otherwise sends them home. */
function Guarded({ permission, anyOf, element }: { permission?: string; anyOf?: string[]; element: React.ReactNode }) {
  const { can, canAny } = useAuth();
  const allowed = (!permission || can(permission)) && (!anyOf || canAny(...anyOf));
  return allowed ? <>{element}</> : <Navigate to="/" replace />;
}

export default function App() {
  const { user, loading, unreachable, retry } = useAuth();
  const { pathname } = useLocation();

  if (!user && unreachable) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
        <p className="text-sm font-bold text-ink-800">{tr('سرور در دسترس نیست.')}</p>
        <p className="max-w-sm text-xs text-ink-500">{tr('نشست شما محفوظ است؛ چند لحظه دیگر خودمان دوباره امتحان می‌کنیم.')}</p>
        <Button variant="secondary" size="sm" onClick={retry}>{tr('تلاش دوباره')}</Button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2">
        <HivaLogo kind="mark" className="h-14 text-ink-900" label={tr('هیوامیس')} />
        <LoadingBlock label={tr('در حال آماده‌سازی…')} />
      </div>
    );
  }

  // The Telegram Mini App (audit F-9) signs in by itself, from what Telegram hands it.
  if (/^\/tg(\/|$)/.test(pathname)) {
    return (
      <Suspense fallback={<LoadingBlock />}>
        <ErrorBoundary><TelegramApp /></ErrorBoundary>
      </Suspense>
    );
  }

  if (!user) return <Login />;

  if (/^\/m(\/|$)/.test(pathname)) {
    return (
      <Suspense fallback={<LoadingBlock />}>
        <ErrorBoundary><Mobile /></ErrorBoundary>
      </Suspense>
    );
  }

  return (
    <DraftProvider>
    <Shell>
      <Suspense fallback={<LoadingBlock />}>
      <ErrorBoundary>
        <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/overview" element={<Dashboard />} />
        <Route path="/drafts" element={<Drafts />} />
        <Route path="/my-work" element={<MyWork />} />
        <Route path="/my-history" element={<MyHistory />} />
        <Route path="/follow-ups" element={<FollowUps />} />
        <Route path="/delegations" element={<Delegations />} />
        <Route path="/me" element={<Me />} />
        <Route path="/people" element={<PeopleDirectory />} />
        <Route path="/people/:id" element={<PersonPage />} />

        <Route path="/leads" element={<Guarded permission="crm.lead.read" element={<LeadsList />} />} />
        <Route path="/sales/new" element={<Guarded permission="crm.lead.write" anyOf={['crm.company.write']} element={<NewCustomer />} />} />
        <Route path="/sales/journey/:companyId" element={<Guarded permission="crm.company.read" element={<CustomerJourney />} />} />
        <Route path="/opportunities" element={<Guarded permission="crm.opportunity.read" element={<OpportunitiesList />} />} />
        <Route path="/opportunities/:id" element={<Guarded permission="crm.opportunity.read" element={<OpportunityDetail />} />} />
        <Route path="/companies" element={<Guarded permission="crm.company.read" element={<CompaniesList />} />} />
        <Route path="/companies/:id" element={<Guarded permission="crm.company.read" element={<CompanyDetail />} />} />

        <Route path="/account" element={<Guarded permission="brief.read" anyOf={['brief.review', 'proposal.write']} element={<AccountDesk />} />} />
        <Route path="/account/journey/:briefId" element={<Guarded permission="brief.read" element={<AccountJourney />} />} />
        <Route path="/briefs" element={<Guarded permission="brief.read" element={<BriefsList />} />} />
        <Route path="/briefs/:id" element={<Guarded permission="brief.read" element={<BriefDetail />} />} />
        <Route path="/proposals" element={<Guarded permission="proposal.read" element={<ProposalsList />} />} />
        <Route path="/proposals/:id" element={<Guarded permission="proposal.read" element={<ProposalDetail />} />} />

        <Route path="/projects" element={<Guarded permission="project.read" element={<ProjectsList />} />} />
        <Route path="/project-updates" element={<Guarded permission="project.read" element={<ProjectUpdates />} />} />
        <Route path="/system-updates" element={<Guarded permission="system.updates" element={<SystemUpdates />} />} />
        <Route path="/task-accountability" element={<Guarded permission="task.monitor" element={<TaskAccountability />} />} />
        <Route path="/account-monitor" element={<Guarded permission="task.assign" element={<AccountMonitor />} />} />
        <Route path="/projects/:id" element={<Guarded permission="project.read" element={<ProjectDetail />} />} />
        <Route path="/projects/:id/ooh" element={<Guarded permission="project.read" element={<OohJourney />} />} />
        <Route path="/operations" element={<Guarded permission="workorder.read" anyOf={['qc.account', 'proposal.integrate', 'workorder.issue', 'traffic.manage']} element={<OperationsDesk />} />} />
        <Route path="/work-orders" element={<Guarded permission="workorder.read" element={<WorkOrdersList />} />} />
        <Route path="/work-orders/:id" element={<Guarded permission="workorder.read" element={<WorkOrderDetail />} />} />
        <Route path="/tasks" element={<Guarded permission="task.read" element={<TasksList />} />} />
        <Route path="/tasks/:id" element={<Guarded permission="task.read" element={<TaskDetail />} />} />

        <Route path="/qc" element={<Guarded permission="qc.read" element={<Quality />} />} />
        <Route path="/changes" element={<Guarded permission="change.read" element={<ChangesList />} />} />
        <Route path="/changes/:id" element={<Guarded permission="change.read" element={<ChangeDetail />} />} />
        <Route path="/suppliers" element={<Guarded permission="supplier.read" element={<Suppliers />} />} />
        <Route path="/suppliers/:id" element={<Guarded permission="supplier.read" element={<Suppliers />} />} />
        <Route path="/traffic" element={<Guarded permission="traffic.read" element={<Traffic />} />} />

        <Route path="/commercial" element={<Guarded anyOf={['contract.draft', 'contract.legal_review', 'contract.approve', 'contract.sign', 'finance.invoice', 'finance.proforma', 'project.authorize']} element={<CommercialDesk />} />} />
        <Route path="/contracts" element={<Guarded permission="contract.read" element={<ContractsList />} />} />
        <Route path="/contracts/:id" element={<Guarded permission="contract.read" element={<ContractDetail />} />} />
        <Route path="/finance" element={<Guarded permission="finance.read" element={<Finance />} />} />

        <Route path="/forms" element={<Guarded permission="form.read" element={<Forms />} />} />
        <Route path="/reports" element={<Guarded permission="report.read" element={<Reports />} />} />
        <Route path="/memory" element={<Memory />} />
        <Route path="/install" element={<Install />} />
        <Route path="/chat" element={<Guarded permission="chat.use" element={<Chat />} />} />
        <Route path="/bookings" element={<Guarded permission="meeting.book" element={<Bookings />} />} />
        <Route path="/bookings/admin" element={<Guarded anyOf={['resource.manage', 'meeting.view_all']} element={<BookingAdmin />} />} />
        <Route path="/bookings/:id" element={<Guarded permission="meeting.book" element={<BookingPage />} />} />
        <Route path="/reception" element={<Guarded permission="reception.checkin" element={<Reception />} />} />
        <Route path="/sites" element={<Guarded anyOf={['venue.read', 'site.read', 'rental.read']} element={<SitesHome />} />} />
        <Route path="/metro" element={<Guarded permission="metro.read" element={<MetroHome />} />} />
        <Route path="/metro/lines/:id" element={<Guarded permission="metro.read" element={<MetroLine />} />} />
        <Route path="/metro/bookings" element={<Guarded permission="metro.read" element={<MetroBookings />} />} />
        <Route path="/metro/bookings/:id" element={<Guarded permission="metro.read" element={<MetroBookings />} />} />
        <Route path="/data-review" element={<Guarded permission="crm.company.read" element={<DataReview />} />} />
        <Route path="/metro/reports" element={<Guarded permission="metro.read" element={<MetroReports />} />} />
        <Route path="/sites/venues" element={<Guarded permission="venue.read" element={<SiteVenues />} />} />
        <Route path="/sites/venues/:id" element={<Guarded permission="venue.read" element={<SiteVenues />} />} />
        <Route path="/sites/projects" element={<Guarded permission="site.read" element={<SiteProjects />} />} />
        <Route path="/sites/projects/:id" element={<Guarded permission="site.read" element={<SiteProjects />} />} />
        <Route path="/sites/rentals" element={<Guarded permission="rental.read" element={<SiteRentals />} />} />
        <Route path="/sites/reminders" element={<Guarded anyOf={['rental.read', 'site.configure', 'venue.sms']} element={<SiteReminders />} />} />
        <Route path="/sites/reports" element={<Guarded anyOf={['venue.read', 'site.read', 'rental.read']} element={<SiteReports />} />} />
        <Route path="/sites/excel" element={<Guarded anyOf={['venue.read', 'site.read', 'rental.read']} element={<SiteExcel />} />} />
        <Route path="/sites/settings" element={<Guarded permission="site.configure" element={<SiteSettings />} />} />
        <Route path="/chat/oversight" element={<Guarded permission="chat.oversight" element={<ChatOversight />} />} />
        <Route path="/chat/:id" element={<Guarded permission="chat.use" element={<Chat />} />} />
        <Route path="/rules" element={<Rules />} />
        <Route path="/onboarding" element={<Guarded permission="admin.settings" element={<Onboarding />} />} />
        <Route path="/ai" element={<Guarded permission="ai.use" element={<Assistant />} />} />
        <Route path="/admin" element={<Guarded anyOf={ADMIN_PERMISSIONS} element={<Admin />} />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </ErrorBoundary>
      </Suspense>
    </Shell>
    </DraftProvider>
  );
}
