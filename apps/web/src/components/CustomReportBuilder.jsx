import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AddOutlined,
  DeleteOutlineOutlined,
  DownloadOutlined,
  PlayArrowOutlined,
  SaveOutlined
} from '@mui/icons-material';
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
  TextField,
  Typography
} from '@mui/material';
import { api } from '../api/client.js';
import { LoadingState } from './LoadingState.jsx';
import { useAutocompleteScroll } from './useAutocompleteScroll.js';
import { formatNumber, formatTimestamp, localIsoHoursAgo, nowIso } from '../utils/format.js';

const units = ['second', 'minute', 'hour', 'day', 'month'];
const operations = [
  ['none', 'N/A (raw value)'],
  ['sum', 'Sum'],
  ['average', 'Average'],
  ['latest', 'Latest value'],
  ['oldest', 'Oldest value'],
  ['minimum', 'Minimum'],
  ['maximum', 'Maximum'],
  ['variance', 'Variance'],
  ['standardDeviation', 'Standard deviation'],
  ['count', 'Count'],
  ['derivative', 'Derivative (rate of change)'],
  ['difference', 'Difference: last − first']
];
const arithmeticOperations = [
  ['none', 'N/A'],
  ['add', 'Add'],
  ['subtract', 'Subtract'],
  ['multiply', 'Multiply'],
  ['divide', 'Divide']
];
const comparisonOperators = [
  ['none', 'No threshold'],
  ['lt', 'Count < reference'],
  ['lte', 'Count ≤ reference'],
  ['eq', 'Count = reference'],
  ['gte', 'Count ≥ reference'],
  ['gt', 'Count > reference']
];
const operationLabel = (value) => operations.find(([key]) => key === value)?.[1] ?? value;
const initialConfig = (parameter = {}) => ({
  exportColumnName:
    parameter.exportColumnName ??
    [parameter.deviceName, parameter.paramName].filter(Boolean).join(' - '),
  samplingMode: 'wholeRange',
  amount: 1,
  unit: 'minute',
  operation: 'sum',
  comparisonOperator: 'none',
  comparisonValue: '',
  arithmeticOperator: 'none',
  operandType: 'constant',
  operandValue: '',
  operandDefinitionId: ''
});
const interval = (config) =>
  config.samplingMode === 'raw'
    ? 'raw'
    : config.samplingMode === 'wholeRange'
      ? 'whole range'
      : `${config.amount} ${config.unit}${config.amount === 1 ? '' : 's'}`;
const newDefinitionId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

function configFromSaved(parameter) {
  const config = { ...initialConfig(parameter), ...parameter };
  if (parameter.sampleInterval === 'whole range') config.samplingMode = 'wholeRange';
  else if (parameter.sampleInterval !== 'raw') {
    const [amount, unit] = parameter.sampleInterval.split(' ');
    config.samplingMode = 'custom';
    config.amount = Number(amount);
    config.unit = unit.replace(/s$/, '');
  }
  return config;
}

export function CustomReportBuilder({ profile }) {
  const queryClient = useQueryClient();
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const allowedPlants = (plantsQuery.data?.plants ?? [])
    .filter((plant) => plant.allowed)
    .map((plant) => plant.plantName);
  const [plantName, setPlantName] = useState('');
  const [devices, setDevices] = useState([]);
  const [parameters, setParameters] = useState([]);
  const deviceListboxProps = useAutocompleteScroll(devices);
  const parameterListboxProps = useAutocompleteScroll(parameters);
  const [configs, setConfigs] = useState({});
  const [reportName, setReportName] = useState('');
  const [savedReportId, setSavedReportId] = useState(null);
  const [startTime, setStartTime] = useState(localIsoHoursAgo(1).slice(0, 16));
  const [endTime, setEndTime] = useState(nowIso().slice(0, 16));
  const devicesQuery = useQuery({
    queryKey: ['custom-report-devices', plantName],
    queryFn: () => api.get(`/plants/${encodeURIComponent(plantName)}/devices`),
    enabled: Boolean(plantName)
  });
  const parametersQuery = useQuery({
    queryKey: ['custom-report-parameters', plantName],
    queryFn: () => api.get(`/plants/${encodeURIComponent(plantName)}/parameters`),
    enabled: Boolean(plantName)
  });
  const query = useMutation({ mutationFn: (body) => api.post('/custom-reports/query', body) });
  const savedReportsQuery = useQuery({
    queryKey: ['saved-custom-reports'],
    queryFn: () => api.get('/custom-reports')
  });
  const parameterOptions = useMemo(() => {
    const selectedNames = new Set(devices.map((device) => device.deviceName));
    return (parametersQuery.data?.parameters ?? []).filter((parameter) =>
      selectedNames.has(parameter.deviceName)
    );
  }, [devices, parametersQuery.data]);
  const body = useMemo(
    () => ({
      plantName,
      startTime: new Date(startTime).toISOString(),
      endTime: new Date(endTime).toISOString(),
      parameters: parameters.map((parameter) => {
        const config = configs[parameter.definitionId] ?? initialConfig(parameter);
        return {
          definitionId: parameter.definitionId,
          parameterId: parameter.id,
          exportColumnName: config.exportColumnName,
          sampleInterval: interval(config),
          operation: config.operation,
          comparisonOperator: config.comparisonOperator,
          ...(config.comparisonOperator !== 'none'
            ? { comparisonValue: Number(config.comparisonValue) }
            : {}),
          arithmeticOperator: config.arithmeticOperator,
          ...(config.arithmeticOperator !== 'none' && config.operandType === 'constant'
            ? { operandType: 'constant', operandValue: Number(config.operandValue) }
            : {}),
          ...(config.arithmeticOperator !== 'none' && config.operandType === 'parameter'
            ? { operandType: 'parameter', operandDefinitionId: config.operandDefinitionId }
            : {})
        };
      })
    }),
    [plantName, startTime, endTime, parameters, configs]
  );
  const updateConfig = (definitionId, patch) =>
    setConfigs((previous) => ({
      ...previous,
      [definitionId]: { ...(previous[definitionId] ?? initialConfig()), ...patch }
    }));
  const selectedSources = useMemo(
    () => [...new Map(parameters.map((parameter) => [parameter.id, parameter])).values()],
    [parameters]
  );
  const selectParameters = (sources) => {
    const selectedIds = new Set(sources.map((parameter) => parameter.id));
    const retained = parameters.filter((parameter) => selectedIds.has(parameter.id));
    const existingIds = new Set(retained.map((parameter) => parameter.id));
    const added = sources
      .filter((parameter) => !existingIds.has(parameter.id))
      .map((parameter) => ({ ...parameter, definitionId: newDefinitionId() }));
    const nextDefinitions = [...retained, ...added];
    setParameters(nextDefinitions);
    setConfigs((previous) =>
      Object.fromEntries(
        nextDefinitions.map((parameter) => [
          parameter.definitionId,
          previous[parameter.definitionId] ?? initialConfig(parameter)
        ])
      )
    );
  };
  const addOperation = (parameter) => {
    const definitionId = newDefinitionId();
    const similarCount = parameters.filter((item) => item.id === parameter.id).length + 1;
    const current = configs[parameter.definitionId] ?? initialConfig(parameter);
    setParameters((previous) => [...previous, { ...parameter, definitionId }]);
    setConfigs((previous) => ({
      ...previous,
      [definitionId]: {
        ...current,
        arithmeticOperator: 'none',
        operandType: 'constant',
        operandDefinitionId: '',
        operandValue: '',
        exportColumnName: `${current.exportColumnName} ${similarCount}`
      }
    }));
  };
  const removeOperation = (definitionId) => {
    setParameters((previous) =>
      previous.filter((parameter) => parameter.definitionId !== definitionId)
    );
    setConfigs((previous) => {
      const next = { ...previous };
      delete next[definitionId];
      for (const [key, config] of Object.entries(next)) {
        if (config.operandDefinitionId === definitionId) {
          next[key] = {
            ...config,
            arithmeticOperator: 'none',
            operandType: 'constant',
            operandDefinitionId: ''
          };
        }
      }
      return next;
    });
  };
  const loadSavedReport = useMutation({
    mutationFn: (id) => api.get(`/custom-reports/${id}`),
    onSuccess: ({ report }) => {
      setSavedReportId(report.id);
      setReportName(report.reportName);
      setPlantName(report.plantName);
      const reportDevices = [
        ...new Map(
          report.parameters.map((parameter) => [
            parameter.deviceId,
            { id: parameter.deviceId, deviceName: parameter.deviceName }
          ])
        ).values()
      ];
      setDevices(reportDevices);
      setParameters(
        report.parameters.map((parameter) => ({ id: parameter.parameterId, ...parameter }))
      );
      setConfigs(
        Object.fromEntries(
          report.parameters.map((parameter) => [parameter.definitionId, configFromSaved(parameter)])
        )
      );
    }
  });
  const saveReport = useMutation({
    mutationFn: ({ id, definition }) =>
      id ? api.put(`/custom-reports/${id}`, definition) : api.post('/custom-reports', definition),
    onSuccess: async (result) => {
      setSavedReportId(result.id);
      await queryClient.invalidateQueries({ queryKey: ['saved-custom-reports'] });
    }
  });
  const rows = query.data?.rows ?? [];
  const canRun =
    parameters.length > 0 &&
    parameters.every((parameter, index) => {
      const config = configs[parameter.definitionId] ?? initialConfig(parameter);
      const thresholdValid =
        config.comparisonOperator === 'none' ||
        (config.operation === 'count' &&
          config.comparisonValue !== '' &&
          Number.isFinite(Number(config.comparisonValue)));
      if (!thresholdValid || !config.exportColumnName.trim()) return false;
      if (config.arithmeticOperator === 'none') return true;
      if (config.operandType === 'constant') {
        return config.operandValue !== '' && Number.isFinite(Number(config.operandValue));
      }
      const preceding = parameters
        .slice(0, index)
        .find((item) => item.definitionId === config.operandDefinitionId);
      return (
        Boolean(preceding) &&
        interval(configs[preceding.definitionId] ?? initialConfig(preceding)) === interval(config)
      );
    });

  if (plantsQuery.isLoading) return <LoadingState />;
  return (
    <>
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                loading={savedReportsQuery.isLoading}
                options={savedReportsQuery.data?.reports ?? []}
                value={
                  (savedReportsQuery.data?.reports ?? []).find(
                    (report) => report.id === savedReportId
                  ) ?? null
                }
                onChange={(_event, value) => value && loadSavedReport.mutate(value.id)}
                getOptionLabel={(option) => `${option.reportName} · ${option.plantName}`}
                renderInput={(params) => <TextField {...params} label="Load saved custom report" />}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField
                label="Saved report name"
                fullWidth
                value={reportName}
                onChange={(event) => setReportName(event.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Stack direction="row" spacing={1}>
                <Button
                  variant="outlined"
                  onClick={() => {
                    setSavedReportId(null);
                    setReportName('');
                  }}
                >
                  Save as new
                </Button>
                <Button
                  variant="contained"
                  startIcon={<SaveOutlined />}
                  disabled={!canRun || !reportName.trim() || saveReport.isPending}
                  onClick={() =>
                    saveReport.mutate({
                      id: savedReportId,
                      definition: { ...body, reportName: reportName.trim() }
                    })
                  }
                >
                  {savedReportId ? 'Update saved report' : 'Save report'}
                </Button>
              </Stack>
            </Grid>
          </Grid>
          {loadSavedReport.error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {loadSavedReport.error.message}
            </Alert>
          )}
          {saveReport.error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {saveReport.error.message}
            </Alert>
          )}
          {saveReport.isSuccess && (
            <Alert severity="success" sx={{ mt: 2 }}>
              Custom report saved.
            </Alert>
          )}
        </CardContent>
      </Card>
      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2}>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                options={allowedPlants}
                value={plantName || null}
                onChange={(_event, value) => {
                  setPlantName(value ?? '');
                  setDevices([]);
                  selectParameters([]);
                }}
                renderInput={(params) => (
                  <TextField {...params} label="1. Search/select one authorized plant" />
                )}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                filterSelectedOptions
                disabled={!plantName}
                loading={devicesQuery.isLoading}
                options={devicesQuery.data?.devices ?? []}
                value={devices}
                slotProps={deviceListboxProps}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                getOptionLabel={(option) => option.deviceName}
                onChange={(_event, value) => {
                  setDevices(value);
                  const selectedNames = new Set(value.map((device) => device.deviceName));
                  selectParameters([
                    ...new Map(
                      parameters
                        .filter((parameter) => selectedNames.has(parameter.deviceName))
                        .map((parameter) => [parameter.id, parameter])
                    ).values()
                  ]);
                }}
                renderInput={(params) => <TextField {...params} label="2. Search/select devices" />}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                filterSelectedOptions
                disabled={!devices.length}
                loading={parametersQuery.isLoading}
                options={parameterOptions}
                value={selectedSources}
                slotProps={parameterListboxProps}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                getOptionLabel={(option) =>
                  `${option.deviceName} · ${option.paramName}${option.unit ? ` (${option.unit})` : ''}`
                }
                groupBy={(option) => option.deviceName}
                onChange={(_event, value) => selectParameters(value)}
                renderInput={(params) => (
                  <TextField {...params} label="3. Search/select parameters" />
                )}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField
                label="From date and time"
                type="datetime-local"
                fullWidth
                value={startTime}
                onChange={(event) => setStartTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField
                label="To date and time"
                type="datetime-local"
                fullWidth
                value={endTime}
                onChange={(event) => setEndTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
          </Grid>
        </CardContent>
      </Card>
      {parameters.map((parameter, index) => {
        const config = configs[parameter.definitionId] ?? initialConfig(parameter);
        const previousParameters = parameters.slice(0, index);
        return (
          <Card
            key={parameter.definitionId}
            sx={{ mb: 2, borderLeft: 4, borderColor: parameter.colour || 'primary.main' }}
          >
            <CardContent>
              <Stack
                direction="row"
                justifyContent="space-between"
                alignItems="center"
                sx={{ mb: 2 }}
              >
                <Typography fontWeight={750}>
                  {index + 1}. {parameter.deviceName} · {parameter.paramName}{' '}
                  {parameter.unit ? `(${parameter.unit})` : ''}
                </Typography>
                <Stack direction="row" spacing={1}>
                  <Button
                    size="small"
                    startIcon={<AddOutlined />}
                    onClick={() => addOperation(parameter)}
                  >
                    Add operation
                  </Button>
                  <Button
                    size="small"
                    color="error"
                    startIcon={<DeleteOutlineOutlined />}
                    onClick={() => removeOperation(parameter.definitionId)}
                  >
                    Remove
                  </Button>
                </Stack>
              </Stack>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        1. Sampling interval
                      </Typography>
                      <FormControl fullWidth size="small">
                        <InputLabel>Interval</InputLabel>
                        <Select
                          label="Interval"
                          value={config.samplingMode}
                          onChange={(event) =>
                            updateConfig(parameter.definitionId, {
                              samplingMode: event.target.value
                            })
                          }
                        >
                          <MenuItem value="raw">Raw</MenuItem>
                          <MenuItem value="wholeRange">Entire selected time range</MenuItem>
                          <MenuItem value="custom">Custom</MenuItem>
                        </Select>
                      </FormControl>
                      {config.samplingMode === 'custom' && (
                        <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                          <TextField
                            size="small"
                            label="Every"
                            type="number"
                            value={config.amount}
                            inputProps={{ min: 1, max: 999999 }}
                            onChange={(event) =>
                              updateConfig(parameter.definitionId, {
                                amount: Math.max(1, Number(event.target.value) || 1)
                              })
                            }
                          />
                          <FormControl fullWidth size="small">
                            <Select
                              value={config.unit}
                              onChange={(event) =>
                                updateConfig(parameter.definitionId, { unit: event.target.value })
                              }
                            >
                              {units.map((unit) => (
                                <MenuItem key={unit} value={unit}>
                                  {unit}
                                </MenuItem>
                              ))}
                            </Select>
                          </FormControl>
                        </Stack>
                      )}
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        display="block"
                        sx={{ mt: 1 }}
                      >
                        Entire selected time range produces one aggregated result. Custom intervals
                        produce one result per interval. N/A returns raw readings.
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        2. Data operation
                      </Typography>
                      <FormControl fullWidth size="small">
                        <InputLabel>Operation</InputLabel>
                        <Select
                          label="Operation"
                          value={config.operation}
                          onChange={(event) =>
                            updateConfig(
                              parameter.definitionId,
                              event.target.value === 'none'
                                ? {
                                    operation: 'none',
                                    samplingMode: 'raw',
                                    comparisonOperator: 'none',
                                    comparisonValue: ''
                                  }
                                : event.target.value === 'count'
                                  ? { operation: 'count' }
                                  : {
                                      operation: event.target.value,
                                      comparisonOperator: 'none',
                                      comparisonValue: ''
                                    }
                            )
                          }
                        >
                          {operations.map(([value, label]) => (
                            <MenuItem key={value} value={value}>
                              {label}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      {config.operation === 'none' && (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          display="block"
                          sx={{ mt: 1 }}
                        >
                          No aggregation: each raw reading is returned, then arithmetic is applied.
                        </Typography>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        3. Arithmetic
                      </Typography>
                      <FormControl fullWidth size="small">
                        <InputLabel>Operation</InputLabel>
                        <Select
                          label="Operation"
                          value={config.arithmeticOperator}
                          onChange={(event) =>
                            updateConfig(parameter.definitionId, {
                              arithmeticOperator: event.target.value
                            })
                          }
                        >
                          {arithmeticOperations.map(([value, label]) => (
                            <MenuItem key={value} value={value}>
                              {label}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        4. Operand
                      </Typography>
                      {config.arithmeticOperator === 'none' ? (
                        <Typography variant="body2" color="text.secondary">
                          No operand needed.
                        </Typography>
                      ) : (
                        <>
                          <FormControl fullWidth size="small">
                            <InputLabel>Use</InputLabel>
                            <Select
                              label="Use"
                              value={config.operandType}
                              onChange={(event) =>
                                updateConfig(parameter.definitionId, {
                                  operandType: event.target.value
                                })
                              }
                            >
                              <MenuItem value="constant">Number</MenuItem>
                              <MenuItem value="parameter" disabled={!previousParameters.length}>
                                Earlier parameter output
                              </MenuItem>
                            </Select>
                          </FormControl>
                          {config.operandType === 'constant' ? (
                            <TextField
                              size="small"
                              label="Number"
                              type="number"
                              fullWidth
                              sx={{ mt: 1 }}
                              value={config.operandValue}
                              onChange={(event) =>
                                updateConfig(parameter.definitionId, {
                                  operandValue: event.target.value
                                })
                              }
                            />
                          ) : (
                            <FormControl fullWidth size="small" sx={{ mt: 1 }}>
                              <InputLabel>Output</InputLabel>
                              <Select
                                label="Output"
                                value={config.operandDefinitionId}
                                onChange={(event) =>
                                  updateConfig(parameter.definitionId, {
                                    operandDefinitionId: event.target.value
                                  })
                                }
                              >
                                {previousParameters.map((previous, previousIndex) => (
                                  <MenuItem
                                    key={previous.definitionId}
                                    value={previous.definitionId}
                                  >
                                    {previousIndex + 1}.{' '}
                                    {operationLabel(
                                      (configs[previous.definitionId] ?? initialConfig(previous))
                                        .operation
                                    )}
                                    : {previous.deviceName} · {previous.paramName}
                                  </MenuItem>
                                ))}
                              </Select>
                            </FormControl>
                          )}
                        </>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        5. Threshold count
                      </Typography>
                      <FormControl fullWidth size="small" disabled={config.operation !== 'count'}>
                        <InputLabel>Condition</InputLabel>
                        <Select
                          label="Condition"
                          value={config.comparisonOperator}
                          onChange={(event) =>
                            updateConfig(parameter.definitionId, {
                              comparisonOperator: event.target.value
                            })
                          }
                        >
                          {comparisonOperators.map(([value, label]) => (
                            <MenuItem key={value} value={value}>
                              {label}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      {config.operation !== 'count' && (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          display="block"
                          sx={{ mt: 1 }}
                        >
                          Select Count to enable a threshold condition.
                        </Typography>
                      )}
                      {config.operation === 'count' && config.comparisonOperator !== 'none' && (
                        <TextField
                          size="small"
                          label="Reference value"
                          type="number"
                          fullWidth
                          sx={{ mt: 1 }}
                          value={config.comparisonValue}
                          onChange={(event) =>
                            updateConfig(parameter.definitionId, {
                              comparisonValue: event.target.value
                            })
                          }
                        />
                      )}
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, md: 3 }}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle2" gutterBottom>
                        6. Export column name
                      </Typography>
                      <TextField
                        size="small"
                        label="Excel / CSV heading"
                        fullWidth
                        value={config.exportColumnName}
                        onChange={(event) =>
                          updateConfig(parameter.definitionId, {
                            exportColumnName: event.target.value
                          })
                        }
                      />
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>
            </CardContent>
          </Card>
        );
      })}
      <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
        <Button
          variant="contained"
          startIcon={<PlayArrowOutlined />}
          disabled={!canRun || query.isPending}
          onClick={() => query.mutate(body)}
        >
          Run custom report
        </Button>
        <Button
          variant="outlined"
          startIcon={<DownloadOutlined />}
          disabled={!rows.length || !profile.downloadAllowed}
          onClick={() =>
            api.download('/exports/custom-reports', { ...body, format: 'csv' }, 'custom-report.csv')
          }
        >
          CSV
        </Button>
        <Button
          variant="outlined"
          disabled={!rows.length || !profile.downloadAllowed}
          onClick={() =>
            api.download(
              '/exports/custom-reports',
              { ...body, format: 'xlsx' },
              'custom-report.xlsx'
            )
          }
        >
          XLSX
        </Button>
      </Stack>
      {parameters.length > 0 && !canRun && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Complete every arithmetic operand. Parameters combined with another parameter must use the
          same sampling interval.
        </Alert>
      )}
      {!profile.downloadAllowed && (
        <Alert severity="info" sx={{ mb: 2 }}>
          You may run and view this report, but your account is not permitted to download it.
        </Alert>
      )}
      {query.error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {query.error.message}
        </Alert>
      )}
      {query.isPending && <LoadingState />}
      {query.data?.truncated && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          The result limit was reached. Narrow the time range or increase sampling.
        </Alert>
      )}
      {rows.length > 0 && (
        <TableContainer component={Card}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Sample time</TableCell>
                {query.data.columns.map((column) => (
                  <TableCell key={column.key}>
                    {column.header}
                    {column.unit ? ` (${column.unit})` : ''}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.sampleTime}>
                  <TableCell>{formatTimestamp(row.sampleTime)}</TableCell>
                  {query.data.columns.map((column) => (
                    <TableCell key={column.key}>{formatNumber(row[column.key])}</TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </>
  );
}
