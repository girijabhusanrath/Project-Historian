import { useState } from 'react';
import { Link as RouterLink, Outlet, useNavigate } from 'react-router-dom';
import {
  AssessmentOutlined,
  DashboardOutlined,
  DescriptionOutlined,
  GridViewOutlined,
  LogoutOutlined,
  Menu as MenuIcon,
  NotificationsActiveOutlined,
  PersonOutlineOutlined,
  TimelineOutlined
} from '@mui/icons-material';
import {
  AppBar,
  Avatar,
  Box,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery
} from '@mui/material';
import { useAuth } from '../auth/AuthContext.jsx';

const drawerWidth = 270;
const navItems = [
  { to: '/', label: 'Plants', icon: <DashboardOutlined /> },
  { to: '/trends', label: 'Historical Trend', icon: <TimelineOutlined /> },
  { to: '/detailed-plant-view', label: 'Detailed Plant View', icon: <GridViewOutlined /> },
  { to: '/alerts', label: 'Current Alerts', icon: <NotificationsActiveOutlined /> },
  { to: '/alert-records', label: 'Alert Records', icon: <AssessmentOutlined /> },
  { to: '/reports', label: 'Report', icon: <DescriptionOutlined /> }
];

function CompanyLogo({ compact = false }) {
  return (
    <Box
      component="img"
      src="/company-logo-placeholder.svg"
      alt="Company logo"
      sx={{ height: compact ? 32 : 36, width: 'auto', display: 'block' }}
    />
  );
}

export function AppShell() {
  const { profile, logout } = useAuth();
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('md'));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarPreferenceKey = `historian.sidebar-collapsed:${profile?.userName ?? 'unknown'}`;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const savedPreference = window.localStorage.getItem(sidebarPreferenceKey);
    return savedPreference === null
      ? window.localStorage.getItem('historian.sidebar-collapsed') === 'true'
      : savedPreference === 'true';
  });
  const [profileAnchor, setProfileAnchor] = useState(null);
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      window.localStorage.setItem(sidebarPreferenceKey, String(next));
      return next;
    });
  };

  const handleSidebarButton = () => {
    if (isDesktop) toggleSidebar();
    else setDrawerOpen(true);
  };

  const drawer = (collapsed) => (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <Toolbar sx={{ justifyContent: collapsed ? 'center' : 'flex-start', px: 1 }}>
        {!collapsed && <CompanyLogo />}
      </Toolbar>
      <Divider />
      <List sx={{ px: 1, py: 2 }}>
        {navItems.map((item) => (
          <ListItemButton
            component={RouterLink}
            to={item.to}
            key={item.to}
            onClick={() => setDrawerOpen(false)}
            sx={{ justifyContent: collapsed ? 'center' : 'flex-start', px: 1.5 }}
          >
            <Tooltip title={collapsed ? item.label : ''} placement="right">
              <ListItemIcon sx={{ minWidth: collapsed ? 0 : 40, justifyContent: 'center' }}>
                {item.icon}
              </ListItemIcon>
            </Tooltip>
            {!collapsed && <ListItemText primary={item.label} />}
          </ListItemButton>
        ))}
      </List>
      <Box sx={{ mt: 'auto', p: 1 }}>
        <Divider sx={{ mb: 1 }} />
        <ListItemButton
          onClick={handleLogout}
          sx={{ justifyContent: collapsed ? 'center' : 'flex-start', px: 1.5 }}
        >
          <Tooltip title={collapsed ? 'Logout' : ''} placement="right">
            <ListItemIcon sx={{ minWidth: collapsed ? 0 : 40, justifyContent: 'center' }}>
              <LogoutOutlined />
            </ListItemIcon>
          </Tooltip>
          {!collapsed && <ListItemText primary="Logout" />}
        </ListItemButton>
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: '#f5f7fb' }}>
      <AppBar
        position="fixed"
        color="inherit"
        elevation={0}
        sx={{ borderBottom: 1, borderColor: 'divider', zIndex: 1300 }}
      >
        <Toolbar>
          <IconButton
            edge="start"
            onClick={handleSidebarButton}
            aria-label={
              isDesktop
                ? sidebarCollapsed
                  ? 'Expand sidebar'
                  : 'Collapse sidebar'
                : 'Open navigation menu'
            }
            aria-expanded={isDesktop ? !sidebarCollapsed : drawerOpen}
            sx={{ mr: 1 }}
          >
            <MenuIcon />
          </IconButton>
          <Box sx={{ display: { xs: 'block', md: 'none' }, mr: 'auto' }}>
            <CompanyLogo compact />
          </Box>
          <Box sx={{ display: { xs: 'none', md: 'block' }, mr: 2 }}>
            <CompanyLogo compact />
          </Box>
          <Typography
            variant="h6"
            fontWeight={800}
            sx={{ flexGrow: 1, display: { xs: 'none', md: 'block' } }}
          >
            Industrial Data Operations
          </Typography>
          <Tooltip title="Show profile">
            <IconButton onClick={(event) => setProfileAnchor(event.currentTarget)}>
              <Avatar sx={{ bgcolor: 'primary.main' }}>
                {profile?.userName?.slice(0, 1).toUpperCase()}
              </Avatar>
            </IconButton>
          </Tooltip>
          <Menu
            anchorEl={profileAnchor}
            open={Boolean(profileAnchor)}
            onClose={() => setProfileAnchor(null)}
          >
            <Box sx={{ px: 2, py: 1.5, minWidth: 250 }}>
              <Stack direction="row" spacing={1} alignItems="center">
                <PersonOutlineOutlined color="action" />
                <Box>
                  <Typography fontWeight={700}>{profile?.userName}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {profile?.role}
                  </Typography>
                </Box>
              </Stack>
              <Typography variant="body2" sx={{ mt: 1 }}>
                {profile?.position || 'Position not configured'}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {profile?.gender || 'Gender not configured'} ·{' '}
                {profile?.dob || 'DOB not configured'}
              </Typography>
            </Box>
            <Divider />
            <MenuItem onClick={handleLogout}>Logout</MenuItem>
          </Menu>
        </Toolbar>
      </AppBar>
      <Drawer
        variant="permanent"
        sx={{
          width: { md: sidebarCollapsed ? 72 : drawerWidth },
          flexShrink: 0,
          display: { xs: 'none', md: 'block' },
          '& .MuiDrawer-paper': {
            width: sidebarCollapsed ? 72 : drawerWidth,
            boxSizing: 'border-box',
            overflowX: 'hidden',
            transition: 'width 180ms ease'
          }
        }}
      >
        {drawer(sidebarCollapsed)}
      </Drawer>
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        sx={{
          display: { md: 'none' },
          '& .MuiDrawer-paper': { width: drawerWidth },
          '& .MuiToolbar-root': { justifyContent: 'space-between' }
        }}
      >
        {drawer(false)}
      </Drawer>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          p: { xs: 2, md: 4 },
          pt: { xs: 11, md: 12 },
          maxWidth: 1800,
          width: '100%',
          mx: 'auto'
        }}
      >
        <Outlet />
      </Box>
    </Box>
  );
}
