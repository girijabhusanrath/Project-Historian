import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { DownloadOutlined, PlayArrowOutlined, TuneOutlined } from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Button,
  Card,
  CardContent,
  FormControl,
  Grid,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField
} from '@mui/material';
import { api } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { CustomReportBuilder } from '../components/CustomReportBuilder.jsx';
import { useAutocompleteScroll } from '../components/useAutocompleteScroll.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatNumber, formatTimestamp, localIsoHoursAgo, nowIso } from '../utils/format.js';

const intervals = ['raw', '1 minute', '5 minutes', '30 minutes', '1 hour', '1 day'];
const inputValue = (iso) => iso.slice(0, 16);

export function ReportPage() {
  const { profile } = useAuth();
  const [showCustomReport, setShowCustomReport] = useState(false);
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const allowedPlants = (plantsQuery.data?.plants ?? [])
    .filter((plant) => plant.allowed)
    .map((plant) => plant.plantName);
  const [plantName, setPlantName] = useState('');
  const parametersQuery = useQuery({
    queryKey: ['report-parameters', plantName],
    queryFn: () => api.get(`/plants/${encodeURIComponent(plantName)}/parameters`),
    enabled: Boolean(plantName)
  });
  const [parameters, setParameters] = useState([]);
  const parameterListboxProps = useAutocompleteScroll(parameters);
  const [startTime, setStartTime] = useState(inputValue(localIsoHoursAgo(1)));
  const [endTime, setEndTime] = useState(inputValue(nowIso()));
  const [sampleInterval, setSampleInterval] = useState('5 minutes');
  const query = useMutation({ mutationFn: (body) => api.post('/reports/query', body) });
  const body = useMemo(
    () => ({
      plantName,
      parameterIds: parameters.length ? parameters.map((parameter) => parameter.id) : [],
      startTime: new Date(startTime).toISOString(),
      endTime: new Date(endTime).toISOString(),
      sampleInterval
    }),
    [plantName, parameters, startTime, endTime, sampleInterval]
  );
  const rows = query.data?.rows ?? [];

  if (plantsQuery.isLoading) return <LoadingState />;
  if (showCustomReport) {
    return (
      <>
        <PageHeader
          title="Custom Report"
          description="Build a parameter-level numerical report. Only administrators can access this builder."
          action={
            <Button variant="outlined" onClick={() => setShowCustomReport(false)}>
              Standard report
            </Button>
          }
        />
        <CustomReportBuilder profile={profile} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Plant Report"
        description="Select one authorized plant and view original historian values in a table."
        action={
          profile?.role === 'admin' ? (
            <Button
              variant="contained"
              startIcon={<TuneOutlined />}
              onClick={() => setShowCustomReport(true)}
            >
              Custom report
            </Button>
          ) : null
        }
      />
      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2}>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                options={allowedPlants}
                value={plantName || null}
                onChange={(_event, value) => {
                  setPlantName(value ?? '');
                  setParameters([]);
                }}
                renderInput={(params) => <TextField {...params} label="Authorized plant" />}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 8 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                options={parametersQuery.data?.parameters ?? []}
                value={parameters}
                onChange={(_event, value) => setParameters(value)}
                slotProps={parameterListboxProps}
                getOptionLabel={(option) => `${option.deviceName} · ${option.paramName}`}
                groupBy={(option) => option.deviceName}
                renderInput={(params) => (
                  <TextField {...params} label="Parameters (leave empty for all)" />
                )}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                label="Start time"
                type="datetime-local"
                fullWidth
                value={startTime}
                onChange={(event) => setStartTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                label="End time"
                type="datetime-local"
                fullWidth
                value={endTime}
                onChange={(event) => setEndTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <FormControl fullWidth>
                <InputLabel>Sample interval</InputLabel>
                <Select
                  label="Sample interval"
                  value={sampleInterval}
                  onChange={(event) => setSampleInterval(event.target.value)}
                >
                  {intervals.map((interval) => (
                    <MenuItem key={interval} value={interval}>
                      {interval}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <Stack direction="row" spacing={1}>
                <Button
                  variant="contained"
                  startIcon={<PlayArrowOutlined />}
                  disabled={!plantName || query.isPending}
                  onClick={() => query.mutate(body)}
                >
                  Run report
                </Button>
                <Button
                  variant="outlined"
                  startIcon={<DownloadOutlined />}
                  disabled={!rows.length}
                  onClick={() =>
                    api.download('/exports/reports', { ...body, format: 'csv' }, 'plant-report.csv')
                  }
                >
                  CSV
                </Button>
                <Button
                  variant="outlined"
                  disabled={!rows.length}
                  onClick={() =>
                    api.download(
                      '/exports/reports',
                      { ...body, format: 'xlsx' },
                      'plant-report.xlsx'
                    )
                  }
                >
                  XLSX
                </Button>
              </Stack>
            </Grid>
          </Grid>
        </CardContent>
      </Card>
      {query.error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {query.error.message}
        </Alert>
      )}
      {query.isPending && <LoadingState />}
      {rows.length > 0 && (
        <TableContainer component={Card}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Time</TableCell>
                <TableCell>Device</TableCell>
                <TableCell>Parameter</TableCell>
                <TableCell>Value</TableCell>
                <TableCell>Unit</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, index) => (
                <TableRow key={`${row.parameterId}-${row.observedAt}-${index}`}>
                  <TableCell>{formatTimestamp(row.observedAt)}</TableCell>
                  <TableCell>{row.deviceName}</TableCell>
                  <TableCell>{row.paramName}</TableCell>
                  <TableCell>{formatNumber(row.value)}</TableCell>
                  <TableCell>{row.unit}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </>
  );
}
