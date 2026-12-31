import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowBackOutlined, DeviceHubOutlined, ExpandMoreOutlined } from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  Chip,
  Divider,
  Grid,
  LinearProgress,
  Popper,
  Stack,
  TextField,
  Typography
} from '@mui/material';
import { api, liveWebSocketUrl } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { formatNumber, formatTimestamp } from '../utils/format.js';

async function loadPublicJson(path) {
  const response = await fetch(`${import.meta.env.BASE_URL}${path}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load layout configuration (${response.status}).`);
  return response.json();
}

function DevicePreview({ plantName, deviceName, active }) {
  const snapshot = useQuery({
    queryKey: ['live-device', plantName, deviceName],
    queryFn: () =>
      api.telemetryGet(
        `/live/plants/${encodeURIComponent(plantName)}/devices/${encodeURIComponent(deviceName)}`
      ),
    enabled: active,
    staleTime: 0
  });
  if (!active) return null;
  if (snapshot.isLoading) return <LinearProgress sx={{ mt: 2 }} />;
  if (snapshot.isError)
    return (
      <Typography variant="caption" color="error">
        Live preview unavailable.
      </Typography>
    );
  return (
    <Box
      sx={{
        width: 360,
        maxHeight: 360,
        overflowY: 'auto',
        p: 1.5,
        borderRadius: 2,
        bgcolor: 'background.paper',
        boxShadow: 5
      }}
    >
      <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
        {deviceName} live parameters
      </Typography>
      <Box>
        {snapshot.data.parameters.map((parameter) => (
          <Box
            key={parameter.paramName}
            sx={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) auto',
              columnGap: 1,
              width: '100%',
              py: 0.5,
              borderBottom: '1px solid',
              borderColor: 'divider'
            }}
          >
            <Typography
              component="div"
              variant="caption"
              sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
            >
              {parameter.paramName}
            </Typography>
            <Typography component="div" variant="caption" sx={{ whiteSpace: 'nowrap' }}>
              <b>{formatNumber(parameter.value)}</b>
              {parameter.unit ? ` ${parameter.unit}` : ''}
            </Typography>
          </Box>
        ))}
      </Box>
      <Typography variant="caption" color="text.secondary">
        All live parameters · latest node timestamps retained individually
      </Typography>
    </Box>
  );
}

function DeviceHighlightRing() {
  const ringRef = useRef(null);

  useEffect(() => {
    const animation = ringRef.current?.animate(
      [{ transform: 'rotate(0deg)', opacity: 0.95 }, { transform: 'rotate(360deg)', opacity: 0 }],
      { duration: 2600, easing: 'linear' }
    );
    return () => animation?.cancel();
  }, []);

  return (
    <Box
      ref={ringRef}
      aria-hidden="true"
      sx={{
        position: 'absolute',
        inset: -3,
        zIndex: 2,
        boxSizing: 'border-box',
        border: '3px solid transparent',
        borderRadius: 'inherit',
        background:
          'conic-gradient(transparent 0deg 300deg, #1976d2 322deg, #90caf9 342deg, transparent 360deg) border-box',
        backgroundClip: 'border-box',
        WebkitMask:
          'linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)',
        WebkitMaskComposite: 'xor',
        mask: 'linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)',
        maskComposite: 'exclude',
        pointerEvents: 'none'
      }}
    />
  );
}

export function PlantPage() {
  const { plantName: encodedPlantName } = useParams();
  const plantName = decodeURIComponent(encodedPlantName);
  const [hoveredDevice, setHoveredDevice] = useState(null);
  const [hoverAnchor, setHoverAnchor] = useState(null);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [collapsedDivisionKeys, setCollapsedDivisionKeys] = useState(() => new Set());
  const [pendingDeviceFocus, setPendingDeviceFocus] = useState(null);
  const [highlightedDevice, setHighlightedDevice] = useState(null);
  const deviceRefs = useRef(new Map());
  const highlightTimerRef = useRef(null);
  const devicesQuery = useQuery({
    queryKey: ['devices', plantName],
    queryFn: () => api.get(`/plants/${encodeURIComponent(plantName)}/devices`)
  });
  const groupsQuery = useQuery({
    queryKey: ['plant-device-groups'],
    queryFn: () => loadPublicJson('layouts/plant-device-groups.json'),
    staleTime: 0,
    retry: false
  });
  const devices = devicesQuery.data?.devices ?? [];
  const configuredDivisions = groupsQuery.data?.plants?.[plantName]?.divisions;
  const configuredGroups = [];
  const assignedDeviceNames = new Set();
  const deviceDivisionKeys = new Map();
  const devicesByName = new Map(
    devices.map((device) => [device.deviceName.toLowerCase(), device])
  );
  if (Array.isArray(configuredDivisions)) {
    for (const division of configuredDivisions) {
      if (!division || typeof division.name !== 'string' || !division.name.trim()) continue;
      const divisionKey = String(division.key ?? division.name);
      const divisionDevices = [];
      for (const configuredName of Array.isArray(division.devices) ? division.devices : []) {
        const normalizedName = String(configuredName).toLowerCase();
        const device = devicesByName.get(normalizedName);
        if (device && !assignedDeviceNames.has(normalizedName)) {
          divisionDevices.push(device);
          assignedDeviceNames.add(normalizedName);
          deviceDivisionKeys.set(normalizedName, divisionKey);
        }
      }
      if (divisionDevices.length) {
        configuredGroups.push({ ...division, key: divisionKey, devices: divisionDevices });
      }
    }
  }
  const unassignedDevices = devices.filter(
    (device) => !assignedDeviceNames.has(device.deviceName.toLowerCase())
  );
  useEffect(() => {
    if (!pendingDeviceFocus) return undefined;
    const frame = requestAnimationFrame(() => {
      const card = deviceRefs.current.get(pendingDeviceFocus);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.querySelector('a')?.focus({ preventScroll: true });
        card.animate(
          [
            {
              transform: 'scale(1)',
              outlineColor: 'rgba(25, 118, 210, 0)',
              boxShadow: '0 0 0 0 rgba(25, 118, 210, 0)'
            },
            {
              transform: 'scale(1.025)',
              outlineColor: 'rgba(25, 118, 210, 0.95)',
              boxShadow: '0 0 0 6px rgba(25, 118, 210, 0.24)',
              offset: 0.22
            },
            {
              transform: 'scale(1.01)',
              outlineColor: 'rgba(25, 118, 210, 0.8)',
              boxShadow: '0 0 0 3px rgba(25, 118, 210, 0.14)',
              offset: 0.7
            },
            {
              transform: 'scale(1)',
              outlineColor: 'rgba(25, 118, 210, 0)',
              boxShadow: '0 0 0 0 rgba(25, 118, 210, 0)'
            }
          ],
          { duration: 2600, easing: 'ease-out' }
        );
        setHighlightedDevice(pendingDeviceFocus);
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          setHighlightedDevice((current) =>
            current === pendingDeviceFocus ? null : current
          );
        }, 2600);
      }
      setPendingDeviceFocus(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingDeviceFocus, collapsedDivisionKeys, plantName]);
  useEffect(
    () => () => window.clearTimeout(highlightTimerRef.current),
    []
  );

  const selectSearchDevice = (deviceName) => {
    setSelectedDevice(deviceName);
    if (!deviceName) {
      setPendingDeviceFocus(null);
      return;
    }
    const divisionKey = deviceDivisionKeys.get(deviceName.toLowerCase());
    if (divisionKey) {
      setCollapsedDivisionKeys((previous) => {
        if (!previous.has(divisionKey)) return previous;
        const next = new Set(previous);
        next.delete(divisionKey);
        return next;
      });
    } else if (unassignedDevices.some((device) => device.deviceName === deviceName)) {
      setCollapsedDivisionKeys((previous) => {
        if (!previous.has('__other_devices__')) return previous;
        const next = new Set(previous);
        next.delete('__other_devices__');
        return next;
      });
    }
    setPendingDeviceFocus(deviceName);
  };
  const renderDeviceGrid = (groupDevices) => (
    <Grid container spacing={2}>
      {groupDevices.map((device) => (
        <Grid
          size={{ xs: 12, sm: 6, lg: 4 }}
          key={device.id}
        >
          <Card
            ref={(element) => {
              if (element) deviceRefs.current.set(device.deviceName, element);
              else deviceRefs.current.delete(device.deviceName);
            }}
            sx={{ position: 'relative', outline: '2px solid transparent', outlineOffset: 2 }}
            onMouseEnter={(event) => {
              setHoveredDevice(device.deviceName);
              setHoverAnchor(event.currentTarget);
            }}
            onMouseLeave={() => {
              setHoveredDevice(null);
              setHoverAnchor(null);
            }}
          >
            {highlightedDevice === device.deviceName && <DeviceHighlightRing />}
            <CardActionArea
              component={RouterLink}
              to={`/plants/${encodeURIComponent(plantName)}/devices/${encodeURIComponent(device.deviceName)}`}
            >
              <CardContent>
                <Stack direction="row" justifyContent="space-between">
                  <Typography variant="h6" fontWeight={750}>
                    {device.deviceName}
                  </Typography>
                  <DeviceHubOutlined color="primary" />
                </Stack>
                <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
                  Live values, gauges, and parameter timestamps
                </Typography>
              </CardContent>
            </CardActionArea>
          </Card>
        </Grid>
      ))}
    </Grid>
  );
  const renderDivision = (key, name, groupDevices) => {
    const expanded = !collapsedDivisionKeys.has(key);
    return (
      <Card key={key} variant="outlined" sx={{ overflow: 'visible' }}>
        <Button
          fullWidth
          aria-expanded={expanded}
          onClick={() =>
            setCollapsedDivisionKeys((previous) => {
              const next = new Set(previous);
              next.has(key) ? next.delete(key) : next.add(key);
              return next;
            })
          }
          sx={{
            justifyContent: 'space-between',
            px: 2,
            py: 1.5,
            color: 'text.primary',
            textTransform: 'none'
          }}
        >
          <Stack direction="row" spacing={1.5} alignItems="center">
            <Typography variant="h6" fontWeight={750}>
              {name}
            </Typography>
            <Chip label={groupDevices.length} size="small" />
          </Stack>
          <ExpandMoreOutlined
            sx={{
              transition: 'transform 180ms ease',
              transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)'
            }}
          />
        </Button>
        {expanded && <Box sx={{ px: 2, pb: 2 }}>{renderDeviceGrid(groupDevices)}</Box>}
      </Card>
    );
  };
  if (devicesQuery.isLoading || groupsQuery.isLoading) return <LoadingState />;
  if (devicesQuery.isError) return <Alert severity="error">{devicesQuery.error.message}</Alert>;
  return (
    <>
      <PageHeader
        title={plantName}
        description="Configured devices. Hover for a live parameter preview; select a device for its live board."
        action={
          <Stack direction="row" spacing={1} alignItems="center">
            <Autocomplete
              options={devices.map((device) => device.deviceName)}
              value={selectedDevice}
              onChange={(_event, value) => selectSearchDevice(value)}
              renderInput={(params) => (
                <TextField {...params} label="Search devices" size="small" />
              )}
              sx={{ minWidth: 260 }}
            />
            <Button component={RouterLink} to="/" startIcon={<ArrowBackOutlined />}>
              All plants
            </Button>
          </Stack>
        }
      />
      {groupsQuery.isError && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Device group configuration could not be loaded. Showing all devices in the default list.
        </Alert>
      )}
      {configuredGroups.length > 0 ? (
        <Stack spacing={3}>
          {configuredGroups.map((division) => (
            renderDivision(division.key, division.name, division.devices)
          ))}
          {unassignedDevices.length > 0 && (
            renderDivision('__other_devices__', 'Other devices', unassignedDevices)
          )}
        </Stack>
      ) : (
        renderDeviceGrid(devices)
      )}
      <Popper
        open={Boolean(hoveredDevice && hoverAnchor)}
        anchorEl={hoverAnchor}
        placement="right-start"
        sx={{ zIndex: (theme) => theme.zIndex.tooltip, pointerEvents: 'none' }}
      >
        {hoveredDevice && <DevicePreview plantName={plantName} deviceName={hoveredDevice} active />}
      </Popper>
    </>
  );
}

export function DevicePage() {
  const { plantName: encodedPlantName, deviceName: encodedDeviceName } = useParams();
  const plantName = decodeURIComponent(encodedPlantName);
  const deviceName = decodeURIComponent(encodedDeviceName);
  const snapshotQuery = useQuery({
    queryKey: ['live-device', plantName, deviceName],
    queryFn: () =>
      api.telemetryGet(
        `/live/plants/${encodeURIComponent(plantName)}/devices/${encodeURIComponent(deviceName)}`
      ),
    staleTime: 0
  });
  const layoutQuery = useQuery({
    queryKey: ['live-device-layout'],
    queryFn: () => loadPublicJson('layouts/live-device-layout.json'),
    staleTime: 0
  });
  const [device, setDevice] = useState(null);

  useEffect(() => {
    if (snapshotQuery.data) setDevice(snapshotQuery.data);
  }, [snapshotQuery.data]);
  useEffect(() => {
    const socket = new WebSocket(liveWebSocketUrl());
    socket.addEventListener('open', () =>
      socket.send(JSON.stringify({ action: 'subscribe', plantName, deviceName }))
    );
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'snapshot') setDevice(message.devices[0] ?? null);
      if (message.type === 'device-update') {
        setDevice((previous) =>
          previous
            ? {
                ...previous,
                parameters: previous.parameters.map(
                  (parameter) =>
                    message.changed.find(
                      (change) => change.deviceNodeId === parameter.deviceNodeId
                    ) ?? parameter
                )
              }
            : previous
        );
      }
    });
    return () => socket.close();
  }, [plantName, deviceName]);

  const parametersByNodeId = useMemo(
    () =>
      new Map(
        (device?.parameters ?? []).map((parameter) => [Number(parameter.deviceNodeId), parameter])
      ),
    [device]
  );
  const layoutColumns = layoutQuery.data?.plants?.[plantName]?.devices?.[deviceName]?.columns;
  const configuredColumns = Array.isArray(layoutColumns) ? layoutColumns.filter(Array.isArray) : [];
  const visibleColumns = configuredColumns.map((column) =>
    column.map((nodeId) => parametersByNodeId.get(Number(nodeId))).filter(Boolean)
  );
  if (snapshotQuery.isLoading && !device) return <LoadingState />;
  if (snapshotQuery.isError && !device)
    return <Alert severity="error">{snapshotQuery.error.message}</Alert>;
  if (layoutQuery.isLoading) return <LoadingState />;
  if (layoutQuery.isError) return <Alert severity="error">{layoutQuery.error.message}</Alert>;
  return (
    <>
      <PageHeader
        title={`${plantName} / ${deviceName}`}
        description="Live board — values are updated only from opc_data and retain a timestamp per parameter."
        action={
          <Button
            component={RouterLink}
            to={`/plants/${encodeURIComponent(plantName)}`}
            startIcon={<ArrowBackOutlined />}
          >
            Devices
          </Button>
        }
      />
      {!visibleColumns.some((column) => column.length > 0) ? (
        <Alert severity="info">
          No parameter node IDs are configured for this device in the live-device layout JSON.
        </Alert>
      ) : (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: `repeat(${visibleColumns.length}, minmax(260px, 1fr))`,
            gap: 2,
            overflowX: 'auto',
            alignItems: 'start'
          }}
        >
          {visibleColumns.map((column, columnIndex) => (
            <Stack spacing={2} key={`column-${columnIndex}`}>
              {column.map((parameter) => (
                <Card
                  key={parameter.deviceNodeId}
                  sx={{ borderTop: 4, borderColor: parameter.colour || 'primary.main' }}
                >
                  <CardContent>
                    <Typography color="text.secondary" variant="body2">
                      {parameter.paramName}
                    </Typography>
                    <Typography variant="h4" fontWeight={800} sx={{ my: 1 }}>
                      {formatNumber(parameter.value)}
                    </Typography>
                    <Chip label={parameter.unit || 'No unit'} size="small" />
                    <Divider sx={{ my: 1.5 }} />
                    <Typography variant="caption" color="text.secondary">
                      {formatTimestamp(parameter.observedAt)}
                    </Typography>
                  </CardContent>
                </Card>
              ))}
            </Stack>
          ))}
        </Box>
      )}
    </>
  );
}
