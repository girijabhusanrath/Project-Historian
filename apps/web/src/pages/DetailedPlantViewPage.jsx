import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RestartAltOutlined, ZoomOutOutlined } from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography
} from '@mui/material';
import { api, liveWebSocketUrl } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { formatNumber } from '../utils/format.js';

async function loadLayout() {
  const response = await fetch(`${import.meta.env.BASE_URL}layouts/detailed-plant-view.json`, {
    cache: 'no-store'
  });
  if (!response.ok) throw new Error(`Could not load detailed plant layout (${response.status}).`);
  return response.json();
}

function parameterMap(devices) {
  return new Map(
    devices.flatMap((device) =>
      device.parameters.map((parameter) => [
        Number(parameter.deviceNodeId),
        { ...parameter, deviceName: device.deviceName }
      ])
    )
  );
}

function nodeIdFromCell(cell) {
  if (Number.isInteger(cell)) return cell;
  if (cell && Number.isInteger(cell.deviceNodeId)) return cell.deviceNodeId;
  return null;
}

export function DetailedPlantViewPage() {
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const layoutQuery = useQuery({ queryKey: ['detailed-plant-layout'], queryFn: loadLayout });
  const allowedPlants = (plantsQuery.data?.plants ?? [])
    .filter((plant) => plant.allowed)
    .map((plant) => plant.plantName);
  const [plantName, setPlantName] = useState('');
  const [readings, setReadings] = useState(() => new Map());
  const [tableZoom, setTableZoom] = useState(1);
  const tableContainerRef = useRef(null);
  const snapshotQuery = useQuery({
    queryKey: ['detailed-plant-live', plantName],
    queryFn: () => api.telemetryGet(`/live/plants/${encodeURIComponent(plantName)}`),
    enabled: Boolean(plantName),
    staleTime: 0
  });

  useEffect(() => {
    if (allowedPlants.length && !allowedPlants.includes(plantName)) setPlantName(allowedPlants[0]);
  }, [allowedPlants, plantName]);

  useEffect(() => {
    if (snapshotQuery.data) setReadings(parameterMap(snapshotQuery.data));
  }, [snapshotQuery.data]);

  useEffect(() => {
    if (!plantName) return undefined;
    const socket = new WebSocket(liveWebSocketUrl());
    socket.addEventListener('open', () =>
      socket.send(JSON.stringify({ action: 'subscribe', plantName }))
    );
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === 'snapshot') {
        setReadings(parameterMap(message.devices ?? []));
      } else if (message.type === 'device-update' && message.plantName === plantName) {
        setReadings((previous) => {
          const next = new Map(previous);
          for (const parameter of message.changed ?? []) {
            next.set(Number(parameter.deviceNodeId), {
              ...parameter,
              deviceName: message.deviceName
            });
          }
          return next;
        });
      }
    });
    return () => socket.close();
  }, [plantName]);

  const layout = layoutQuery.data?.plants?.[plantName];
  const tableColumns = Array.isArray(layout?.columns) ? layout.columns : [];
  const tableRows = useMemo(() => (Array.isArray(layout?.rows) ? layout.rows : []), [layout]);
  const fitColumns = () => {
    const availableWidth = tableContainerRef.current?.clientWidth ?? 0;
    if (!availableWidth) return;
    const configuredWidth =
      180 + tableColumns.reduce((total, column) => total + (Number(column.width) || 180), 0);
    setTableZoom(Math.min(1, availableWidth / configuredWidth));
  };

  if (plantsQuery.isLoading || layoutQuery.isLoading) return <LoadingState />;
  if (plantsQuery.isError) return <Alert severity="error">{plantsQuery.error.message}</Alert>;
  if (layoutQuery.isError) return <Alert severity="error">{layoutQuery.error.message}</Alert>;

  return (
    <>
      <PageHeader
        title={layout?.title ?? 'Detailed Plant View'}
        description="Live plant values arranged using the configured plant layout."
        action={
          <Autocomplete
            options={allowedPlants}
            value={plantName || null}
            onChange={(_event, value) => {
              setPlantName(value ?? '');
              setReadings(new Map());
            }}
            renderInput={(params) => <TextField {...params} label="Select plant" size="small" />}
            sx={{ minWidth: 260 }}
          />
        }
      />
      {!allowedPlants.length && <Alert severity="info">No authorized plants are available.</Alert>}
      {plantName && !layout && (
        <Alert severity="info">
          No detailed table layout is configured for {plantName} in
          public/layouts/detailed-plant-view.json.
        </Alert>
      )}
      {plantName && layout && snapshotQuery.isError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {snapshotQuery.error.message}
        </Alert>
      )}
      {plantName && layout && (
        <>
          <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ mb: 1 }}>
            <Button
              size="small"
              variant="outlined"
              startIcon={<ZoomOutOutlined />}
              onClick={() => setTableZoom((zoom) => Math.max(0.1, zoom * 0.9))}
              disabled={tableZoom <= 0.1}
            >
              Zoom out
            </Button>
            <Button
              size="small"
              variant="outlined"
              onClick={fitColumns}
            >
              Fit all columns
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<RestartAltOutlined />}
              onClick={() => setTableZoom(1)}
              disabled={tableZoom === 1}
            >
              Reset zoom
            </Button>
          </Stack>
          <TableContainer ref={tableContainerRef} component={Card} sx={{ overflowX: 'auto' }}>
          <Table size="small" stickyHeader style={{ zoom: tableZoom }}>
            <TableHead>
              <TableRow>
                <TableCell sx={{ minWidth: 180, fontWeight: 800 }}>
                  {layout.rowHeader ?? 'Row'}
                </TableCell>
                {tableColumns.map((column) => (
                  <TableCell
                    key={column.key}
                    sx={{ minWidth: column.width ?? 180, fontWeight: 800 }}
                  >
                    {column.header}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {tableRows.map((row) => (
                <TableRow key={row.key} hover>
                  <TableCell sx={{ fontWeight: 700 }}>{row.header}</TableCell>
                  {tableColumns.map((column) => {
                    const mapping = row.cells?.[column.key];
                    const nodeId = nodeIdFromCell(mapping);
                    const reading = nodeId === null ? null : readings.get(nodeId);
                    return (
                      <TableCell key={column.key}>
                        {reading ? (
                          <Stack spacing={0.25} sx={{ minWidth: 140 }}>
                            <Typography fontWeight={800}>
                              {formatNumber(reading.value)} {reading.unit ?? ''}
                            </Typography>
                          </Stack>
                        ) : (
                          <Typography color="text.disabled">—</Typography>
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
              {!tableRows.length && (
                <TableRow>
                  <TableCell colSpan={tableColumns.length + 1}>
                    <Box sx={{ py: 2, color: 'text.secondary' }}>
                      No rows are configured for this plant layout.
                    </Box>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          </TableContainer>
        </>
      )}
    </>
  );
}
